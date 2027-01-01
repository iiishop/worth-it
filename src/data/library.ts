import { itemRefunds, sameLock, type RefundInput } from "../domain/itemRefund";
import { burnPoolSchema, type BurnPool } from "../domain/burnPool";
import { checkPools, fundingLedger, poolFlow } from "./poolLedger";
import { fallback } from "../services/fxRates";
import {
  UnavailableBalance,
  Wallet,
  walletFields,
  validateWallet,
} from "./wallet";
import { encodeCardArt, type CardArt } from "../services/cardArt";
import { cashSource } from "../domain/accounts";
import { isAutomatic, reconcile } from "../domain/settlement";
import type { PayrollProfile } from "../domain/payroll";
import {
  cashFlowSummary,
  cashFlowSchema,
  sale,
  saleId,
  type CashFlowRecord,
} from "../domain/cashflow";
import {
  snapshot,
  holdingSchema,
  quoteKey,
  sameInstrument,
  withoutQuote,
  snapshotSchema,
  type HoldingRecord,
  type NetWorthSnapshotRecord,
} from "../domain/holdings";
import type { FxRecord, Currency, Rates } from "../domain/currency";
import {
  financeFields,
  consistent,
  legacyFinance,
  consistentEngine,
  salaryFlow,
} from "./finance";
import { boundedPeriods } from "../domain/infrequentWeight";
import { localDay } from "../domain/cost";
import {
  categoryAffinitySchema,
  updateCategories,
  type CategoryTable,
} from "./categoryStats";
import type { CachedYear } from "../services/cnHolidaySync";
import {
  engineSchema,
  changeRenewal,
  type Posting,
  type RecurringChargeRecord,
  type PayRun,
} from "../domain/recurring";
import { scanDue, trialDue, type Lookup } from "./posting";
import { shanghaiDate } from "../domain/civil";
import Dexie, { type Table } from "dexie";
import { z } from "zod";
import {
  itemSchema,
  ownerSchema,
  type OwnerRecord,
  settingsSchema,
  categorySchema,
  type ItemRecord,
  type AppSettings,
  type CategoryRecord,
} from "../domain/model";

import {
  affinitySchema,
  historyStats,
  updateAffinity,
  type AffinityTable,
} from "./tagStats";

const defaultOwners: OwnerRecord[] = [
  {
    id: "self",
    name: "我的",
    icon: "user",
    colorToken: "warm",
    isBuiltIn: true,
    order: 0,
  },
  {
    id: "partner",
    name: "送女朋友",
    icon: "gift",
    colorToken: "rose",
    isBuiltIn: false,
    isPreset: true,
    order: 1,
  },
];

const defaults: z.input<typeof settingsSchema> = {
  themeMode: "dark",
  currencySymbol: "¥",
  hapticsEnabled: true,
};
const builtins: CategoryRecord[] = [
  ["digital", "数码", "phone", "sky"],
  ["clothes", "服饰", "shirt", "violet"],
  ["home", "家居", "sofa", "amber"],
  ["peripheral", "外设", "keyboard", "indigo"],
  ["daily", "日用美妆", "sparkles", "rose"],
  ["hobby", "兴趣收藏", "heart", "green"],
  ["other", "其他", "box", "slate"],
].map(([id, name, icon, color], order) => ({
  id,
  name,
  icon,
  color,
  order,
  builtin: true,
}));

const legacyMoney = { currency: "CNY", fxRateToBase: "1", baseCurrency: "CNY" };
const oldItem = z.preprocess(
  (value) => ({ ...legacyMoney, ...(value as object) }),
  itemSchema,
);
const legacyItem = oldItem.refine(
  (row) => row.itemKind === "durable" && !row.isReceivedGift,
);
const snapshotFields = {
  items: z.array(
    z.preprocess(
      (value) => ({ ...(value as object), ownerId: "self", tags: [] }),
      legacyItem,
    ),
  ),
  categories: z.array(categorySchema),
  settings: settingsSchema,
};
const modernFields = {
  ...snapshotFields,
  exportedAt: z.iso.datetime(),
  owners: z.array(ownerSchema),
  categoryAffinity: z.array(categoryAffinitySchema).optional(),
  tagAffinity: z.array(affinitySchema).optional(),
};
const backup = z
  .discriminatedUnion("version", [
    z.strictObject({ version: z.literal(1), ...snapshotFields }),
    z.strictObject({
      version: z.literal(2),
      exportedAt: z.iso.datetime(),
      ...snapshotFields,
    }),
    z.strictObject({
      ...modernFields,
      version: z.literal(3),
      items: z.array(legacyItem),
    }),
    z.strictObject({
      ...modernFields,
      version: z.literal(4),
      items: z.array(oldItem),
    }),
    z.strictObject({
      ...modernFields,
      ...financeFields,
      version: z.literal(5),
      items: z.array(itemSchema),
    }),
    z.strictObject({
      ...modernFields,
      ...financeFields,
      version: z.literal(6),
      engine: engineSchema,
      items: z.array(itemSchema),
    }),
    z.strictObject({
      ...modernFields,
      ...financeFields,
      ...walletFields,
      version: z.literal(7),
      engine: engineSchema,
      items: z.array(itemSchema),
      cardArt: z
        .array(z.strictObject({ accountId: z.string(), image: z.string() }))
        .optional(),
    }),
    z.strictObject({
      ...modernFields,
      ...financeFields,
      ...walletFields,
      version: z.literal([8, 9]),
      pools: z.array(burnPoolSchema),
      engine: engineSchema,
      items: z.array(itemSchema),
      cardArt: z
        .array(z.strictObject({ accountId: z.string(), image: z.string() }))
        .optional(),
    }),
  ])
  .transform((snapshot) =>
    "owners" in snapshot ? snapshot : { ...snapshot, owners: defaultOwners },
  )
  .transform((snapshot) =>
    "cashFlows" in snapshot
      ? snapshot
      : { ...snapshot, ...legacyFinance(snapshot.items) },
  )
  .refine(consistentEngine, "自动流水与周期记录不一致")
  .refine(consistent, "资金记录或币种不一致")
  .refine((snapshot) => {
    const { items, categories, owners } = snapshot;
    const ownerIds = new Set(owners.map((o) => o.id));
    const self = owners.find((o) => o.id === "self");
    if (
      !self ||
      JSON.stringify(self) !== JSON.stringify(defaultOwners[0]) ||
      ownerIds.size !== owners.length ||
      new Set(owners.map((o) => o.name)).size !== owners.length ||
      items.some((i) => !ownerIds.has(i.ownerId))
    )
      return false;
    const parents = items.flatMap((i) =>
      i.reorderedFrom ? [i.reorderedFrom] : [],
    );
    if (new Set(parents).size !== parents.length) return false;
    const ids = new Map(categories.map((c) => [c.id, c]));
    return (
      (!("engine" in snapshot) ||
        snapshot.engine.charges.every(
          (r) =>
            ownerIds.has(r.ownerId) && (!r.categoryId || ids.has(r.categoryId)),
        )) &&
      ids.size === categories.length &&
      new Set(categories.map((c) => c.name)).size === categories.length &&
      new Set(items.map((i) => i.id)).size === items.length &&
      items.every((i) => ids.has(i.categoryId)) &&
      categories.filter((c) => c.builtin).length === builtins.length &&
      builtins.every((c) => JSON.stringify(ids.get(c.id)) === JSON.stringify(c))
    );
  }, "重复记录、分类或归属引用无效或内置记录已改变");

function feeSource(flow: CashFlowRecord) {
  return flow.direction === "non_living_outflow"
    ? flow.feeForTransferId
    : undefined;
}

// A receipt can claim a manual credit only if the match is unique in both directions.
function salaryMatches(cash: CashFlowRecord[], planned: CashFlowRecord[]) {
  const key = (f: CashFlowRecord) =>
    JSON.stringify([f.date, f.amountCents, f.currency, f.potBalanceId]);
  const matches = new Map<string, CashFlowRecord | null>();
  for (const f of cash) {
    if (f.category !== "salary" || f.ownerId !== "self" || isAutomatic(f))
      continue;
    const k = key(f);
    matches.set(k, matches.has(k) || f.linkedItemId ? null : f);
  }
  const seen = new Set<string>();
  for (const f of planned) {
    if (f.category !== "salary") continue;
    const k = key(f);
    if (seen.has(k) && matches.has(k)) matches.set(k, null);
    seen.add(k);
  }
  return (f: CashFlowRecord) =>
    f.category === "salary" ? matches.get(key(f)) : undefined;
}
function checkedBackup(input: unknown, mode: "export" | "restore") {
  const data = backup.parse(input);
  if (
    data.version !== 9 &&
    data.items.some((i) => i.infrequentPeriods !== undefined)
  )
    throw Error("旧版备份不能包含不常用时段");
  if ("pools" in data) checkPools(data);
  else if (data.cashFlows.some(poolFlow))
    throw Error("旧版备份不能包含额度池流水");
  const slots = new Map(
    "accounts" in data ? data.potBalances.map((b) => [b.id, b.currency]) : [],
  );
  function verify(rows: { potBalanceId?: string; currency?: Currency }[]) {
    for (const r of rows)
      if (r.potBalanceId && slots.get(r.potBalanceId) !== (r.currency ?? "CNY"))
        throw Error("账户引用或币种无效");
  }
  if ("accounts" in data) {
    validateWallet(data, data.items);
    const fees = new Map<string, CashFlowRecord>();
    for (const f of data.cashFlows) {
      const source = feeSource(f);
      if (!source) continue;
      if (fees.has(source)) throw Error("重复互转手续费");
      fees.set(source, f);
    }
    for (const t of data.transfers) {
      if (!t.financialCost || t.reversedAt !== undefined) continue;
      const flow = fees.get(t.id);
      if (
        !flow ||
        flow.category !== "other_out" ||
        flow.amountCents !== t.financialCost ||
        flow.currency !== slots.get(t.fromId) ||
        flow.potBalanceId ||
        flow.linkedItemId ||
        flow.ownerId !== "self" ||
        flow.date !== shanghaiDate(t.createdAt)
      )
        throw Error("互转手续费流水不一致");
      fees.delete(t.id);
    }
    if (fees.size) throw Error("缺少对应转账");
    const cards = new Set(data.accounts.map((a) => a.id));
    const images = data.cardArt ?? [];
    if (
      images.some((a) => !cards.has(a.accountId)) ||
      new Set(images.map((a) => a.accountId)).size !== images.length
    )
      throw Error("卡面引用无效");
  } else if (
    data.cashFlows.some(feeSource) ||
    data.items.some(
      (i) => i.potBalanceId || (i.status === "sold" && i.resalePotId),
    )
  )
    throw Error("旧版备份不能关联账户");
  verify(data.cashFlows);
  if ("engine" in data) {
    verify(data.engine.charges);
    verify(data.engine.profiles);
    verify(data.engine.payRuns);

    const ledger = reconcile(data.engine, data.cashFlows);
    if (ledger.conflicts.size) throw Error("自动流水与周期记录不一致");
    if (mode === "restore") {
      const { invalid } = trialDue(
        shanghaiDate(Date.now()),
        data.settings.baseCurrency,
        data.fxCache,
        data.engine.charges,
        data.engine.payRuns,
        ledger,
      );
      if (invalid.length) throw RangeError("备份自动记账金额超出范围");
    }
  }
  return data;
}

function parseBackup(json: string) {
  return checkedBackup(JSON.parse(json), "restore");
}

type LocalInput<T> = T extends unknown
  ? Omit<T, "currency" | "baseCurrency" | "fxRateToBase"> & {
      currency?: never;
      baseCurrency?: never;
      fxRateToBase?: never;
    }
  : never;
function withBase<T extends { currency?: Currency }>(
  value: T,
  baseCurrency: Currency,
) {
  if (value.currency !== undefined) return { baseCurrency, ...value };
  return { currency: baseCurrency, fxRateToBase: "1", baseCurrency, ...value };
}
export class Library extends Wallet {
  declare cashFlows: Table<CashFlowRecord, string>;
  declare holdings: Table<HoldingRecord, string>;
  declare netWorthSnapshots: Table<NetWorthSnapshotRecord, string>;
  // Transient request receipts are deliberately invalidated by restore.
  declare marketChecks: Table<
    {
      key: string;
      token: string;
      day: string;
      reason?: string;
      startedAt: number;
    },
    string
  >;
  declare fxCache: Table<FxRecord, [Currency, Currency]>;
  declare holidayAttempts: Table<number, number>;
  declare holidays: Table<CachedYear, number>;
  declare charges: Table<RecurringChargeRecord, string>;
  declare profiles: Table<PayrollProfile, string>;
  declare payRuns: Table<PayRun, string>;
  declare pools: Table<BurnPool, string>;
  savePool(input: BurnPool, expected?: BurnPool) {
    return this.writePool(burnPoolSchema.parse(input), expected);
  }
  removePool(expected: BurnPool) {
    return this.writePool(undefined, expected);
  }
  private writePool(next: BurnPool | undefined, expected?: BurnPool) {
    return this.transaction(
      "rw",
      [
        this.pools,
        this.categories,
        this.owners,
        this.settings,
        this.cashFlows,
        ...this.balanceTables,
      ],
      async () => {
        const id = next?.id ?? expected!.id;
        const stored = await this.pools.get(id);
        const old = stored && burnPoolSchema.parse(stored);
        if (
          next &&
          (!(await this.categories.get(next.categoryId)) ||
            !(await this.owners.get(next.ownerId)) ||
            next.baseCurrency !== (await this.preferences()).baseCurrency)
        )
          throw Error("额度池引用或主币种无效");
        const derive = fundingLedger(
          await this.pots.toArray(),
          await this.potBalances.toArray(),
        );
        const after = next ? derive(next) : [];
        if (next) next = burnPoolSchema.parse(next);
        if (JSON.stringify(old) === JSON.stringify(next)) return old;
        if (
          JSON.stringify(old) !==
          JSON.stringify(expected && burnPoolSchema.parse(expected))
        )
          throw Error("额度池已变化，请重新核对");
        const before = old ? derive(old) : [];
        const previous = await this.cashFlows.bulkGet(before.map((f) => f.id));
        const history = new Map<string, Rates | undefined>();
        before.forEach((f, i) => {
          const actual = previous[i];
          if (
            !actual ||
            JSON.stringify({
              ...cashFlowSchema.parse(actual),
              priorRates: undefined,
            }) !== JSON.stringify(f)
          )
            throw Error("充值流水已变化");
          if (actual.currency === next?.currency)
            history.set(f.id, actual.priorRates);
        });
        await this.applyFlows(before, after);
        await this.cashFlows.bulkDelete(before.map((f) => f.id));
        await this.cashFlows.bulkAdd(
          after.map((f) => ({ ...f, priorRates: history.get(f.id) })),
        );
        if (next) await this.pools.put(next);
        else await this.pools.delete(id);
        return next;
      },
    );
  }
  declare postings: Table<Posting, string>;
  declare owners: Table<OwnerRecord, string>;
  declare categoryAffinity: CategoryTable;
  declare tagAffinity: AffinityTable;
  get itemWriteTables() {
    return [
      this.items,
      this.pools,
      this.owners,
      this.categories,
      ...this.balanceTables,
      this.tagAffinity,
      this.categoryAffinity,
      this.charges,
      this.cashFlows,
      this.fxCache,
      this.settings,
    ];
  }
  declare items: Table<ItemRecord, string>;
  declare categories: Table<CategoryRecord, string>;
  declare settings: Table<z.input<typeof settingsSchema>, string>;
  constructor(name = "WorthIt") {
    // Wait for durable commits before acknowledging writes in Android WebView.
    super(name, { chromeTransactionDurability: "strict" });
    this.version(1).stores({
      items: "id,categoryId,purchaseDate,status,updatedAt",
      categories: "id,&name,order",
      settings: "",
    });
    this.version(2)
      .stores({
        items: "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags",
        owners: "id,&name,order",
        tagAffinity: "[key+tag],key",
      })
      .upgrade(async (tx) => {
        await tx.table("owners").bulkAdd(defaultOwners);
        await tx
          .table("items")
          .toCollection()
          .modify({ ownerId: "self", tags: [] });
      });
    this.version(3)
      .stores({ categoryAffinity: "[key+categoryId],key" })
      .upgrade(async (tx) => {
        await updateCategories(
          tx.table("categoryAffinity"),
          [],
          await tx.table("items").toArray(),
        );
      });
    this.version(4)
      .stores({
        items:
          "id,categoryId,purchaseDate,status,updatedAt,ownerId,*tags,itemKind,&reorderedFrom",
      })
      .upgrade(async (tx) => {
        await tx
          .table("items")
          .toCollection()
          .modify({ itemKind: "durable", isReceivedGift: false });
      });
    this.version(5)
      .stores({
        cashFlows: "id,date,ownerId,linkedItemId",
        holdings: "id,[market+symbol]",
        netWorthSnapshots: "date",
        marketChecks: "key",
        fxCache: "[currency+baseCurrency]",
      })
      .upgrade(async (tx) => {
        await tx
          .table("settings")
          .toCollection()
          .modify({ baseCurrency: "CNY", investmentsEnabled: true });
        await tx.table("items").toCollection().modify(legacyMoney);
        const sold = await tx
          .table("items")
          .where("status")
          .equals("sold")
          .toArray();
        await tx.table("cashFlows").bulkAdd(legacyFinance(sold).cashFlows);
      });
    this.version(6).stores({
      cashFlows: "id,date,ownerId,linkedItemId,&periodKey",
      holidays: "year",
      holidayAttempts: "",
      charges: "id,ownerId,categoryId",
      profiles: "id",
      payRuns: "id,date",
      postings: "periodKey,date",
    });
    this.version(7).stores({
      cardArt: "accountId",
      accounts: "id,order",
      pots: "id,accountId",
      potBalances: "id,&[potId+currency],potId",
      transfers: "id,fromId,toId",
      adjustments: "id,potBalanceId",
    });
    this.version(8).stores({ pools: "id,ownerId,categoryId" });
    // Optional history lives on items. Keep legacy rows byte-for-byte intact
    // and prevent older strict readers from opening an upgraded database.
    this.version(9).stores({});
    this.on("populate", (tx) => tx.table("owners").bulkAdd(defaultOwners));
  }
  listOwners() {
    return this.owners.orderBy("order").toArray();
  }
  async upsertOwner(value: OwnerRecord) {
    const owner = ownerSchema.parse(value);
    if (owner.isBuiltIn) throw Error("不可覆盖默认归属");
    await this.owners.put(owner);
  }
  async reorderOwners(ids: readonly string[]) {
    await this.transaction("rw", this.owners, async () => {
      const rows = await this.listOwners();
      const order = new Map(ids.map((id, index) => [id, index]));
      if (
        ids[0] !== "self" ||
        order.size !== ids.length ||
        rows.length !== ids.length ||
        rows.some((o) => !order.has(o.id))
      )
        throw Error("归属列表无效或已改变");
      await this.owners.bulkPut(
        rows.map((o) => ({ ...o, order: order.get(o.id)! })),
      );
    });
  }
  async moveToSelfAndRemoveOwner(id: string) {
    await this.transaction(
      "rw",
      [this.owners, this.items, this.cashFlows, this.charges, this.pools],
      async () => {
        if (id === "self" || !(await this.owners.get("self")))
          throw Error("不可删除默认归属");
        await this.items
          .where("ownerId")
          .equals(id)
          .modify({ ownerId: "self" });
        await this.cashFlows
          .where("ownerId")
          .equals(id)
          .modify({ ownerId: "self" });
        await this.charges
          .where("ownerId")
          .equals(id)
          .modify({ ownerId: "self" });
        await this.pools
          .where("ownerId")
          .equals(id)
          .modify({ ownerId: "self" });
        await this.owners.delete(id);
      },
    );
  }
  historyStats(input: Parameters<typeof historyStats>[1]) {
    return historyStats(this.tagAffinity, input);
  }
  async setChargeActive(
    id: string,
    active: boolean,
    effective = shanghaiDate(Date.now()),
  ) {
    return this.transaction("rw", this.charges, async () => {
      const rule = await this.charges.get(id);
      if (!rule) throw Error("计划不存在");
      const next = changeRenewal(rule, active, effective);
      await this.charges.put(next);
      return next;
    });
  }
  async initialize(lookup?: Lookup) {
    await this.initializeWithReport(lookup);
  }
  async initializeWithReport(lookup?: Lookup) {
    await this.transaction("rw", this.categories, this.settings, async () => {
      for (const category of builtins) {
        if (!(await this.categories.get(category.id)))
          await this.categories.add(category);
      }
      if (!(await this.settings.get("app")))
        await this.settings.add(defaults, "app");
    });
    return scanDue(this, shanghaiDate(Date.now()), lookup);
  }
  async preferences() {
    return settingsSchema.parse(await this.settings.get("app"));
  }
  async saveSettings(value: Partial<AppSettings>) {
    await this.transaction(
      "rw",
      Dexie.currentTransaction
        ? [this.settings]
        : [
            this.settings,
            this.pools,
            this.items,
            this.cashFlows,
            this.netWorthSnapshots,
          ],
      async () => {
        const old = await this.preferences();
        const next = settingsSchema.parse({ ...old, ...value });
        if (
          next.baseCurrency !== old.baseCurrency &&
          ((await this.pools.count()) ||
            (await this.items.count()) ||
            (await this.cashFlows.count()) ||
            (await this.netWorthSnapshots.count()))
        )
          throw Error("已有历史金额，无法直接更改主币种");
        await this.settings.put(next, "app");
      },
    );
  }
  // Only the fee belongs to the non-living ledger. Both wallet legs already
  // include the fee, so this derived flow must never have a payment binding.
  override transfer(value: Parameters<Wallet["transfer"]>[0]) {
    return this.transaction(
      "rw",
      [...this.movementTables, this.settings, this.cashFlows, this.fxCache],
      async () => {
        const existing = await this.transfers.get(value.id);
        const t = await super.transfer(value);
        if (!existing && t.financialCost) {
          const { baseCurrency } = await this.preferences();
          const { currency } = (await this.potBalances.get(t.fromId))!;
          const to = (await this.potBalances.get(t.toId))!;
          const date = shanghaiDate(t.createdAt);
          const cached = await this.fxCache.get([currency, baseCurrency]);
          const rate =
            currency === baseCurrency
              ? "1"
              : ((to.currency === baseCurrency ? t.rate : undefined) ??
                (cached && cached.date <= date
                  ? cached.rateToBase
                  : undefined));
          await this.cashFlows.add(
            cashFlowSchema.parse({
              id: crypto.randomUUID(),
              feeForTransferId: t.id,
              ownerId: "self",
              direction: "non_living_outflow",
              category: "other_out",
              amountCents: t.financialCost,
              date,
              tags: [],
              currency,
              baseCurrency,
              fxRateToBase: rate ?? fallback(currency, baseCurrency),
              note: rate ? "互转手续费" : "互转手续费 · 内置参考",
            }),
          );
        }
        return t;
      },
    );
  }
  override reverseMovement(id: string) {
    return this.transaction(
      "rw",
      [...this.movementTables, this.cashFlows],
      async () => {
        const t = await this.transfers.get(id);
        await super.reverseMovement(id);
        if (t?.financialCost && t.reversedAt === undefined) {
          const fees = await this.cashFlows
            .filter((f) => feeSource(f) === id)
            .toArray();
          if (fees.length !== 1) throw Error("互转手续费流水不一致");
          await this.cashFlows.delete(fees[0].id);
        }
      },
    );
  }
  get flowTables() {
    return [
      this.cashFlows,
      this.owners,
      this.items,
      this.settings,
      ...this.balanceTables,
    ];
  }

  private linkedRefunds(id: string) {
    return this.cashFlows
      .where("linkedItemId")
      .equals(id)
      .filter((f) => f.category === "refund")
      .toArray();
  }
  // Local replay barrier survives restart. A backup restore replaces the
  // entire ledger and clears local operation receipts along with settings.
  private get refundVoids() {
    return this.table<boolean, string>("settings");
  }
  refundItem(expected: ItemRecord, input: RefundInput) {
    return this.transaction("rw", this.flowTables, async () => {
      const item = await this.items.get(expected.id);
      if (
        !item ||
        item.createdAt !== expected.createdAt ||
        item.ownerId !== expected.ownerId ||
        item.purchaseDate !== expected.purchaseDate ||
        item.purchasePrice !== expected.purchasePrice ||
        item.potBalanceId !== expected.potBalanceId ||
        !sameLock(item, expected)
      )
        throw Error("原单已变更，请刷新后核对");
      const {
        ownerId,
        currency,
        baseCurrency,
        fxRateToBase,
        priorRates,
        potBalanceId,
        tags,
      } = item;
      const row = cashFlowSchema.parse({
        id: input.id,
        date: input.date,
        amountCents: input.amountCents,
        direction: "income",
        category: "refund",
        linkedItemId: item.id,
        ownerId,
        currency,
        baseCurrency,
        fxRateToBase,
        priorRates,
        potBalanceId,
        tags,
      });
      await this.saveCashFlow(row);
      return row.id;
    });
  }
  undoItemRefund(itemId: string, id: string) {
    return this.transaction("rw", this.flowTables, async () => {
      const row = await this.cashFlows.get(id);
      if (!row) return;
      const item = await this.items.get(itemId);
      if (
        !item ||
        row.category !== "refund" ||
        row.linkedItemId !== itemId ||
        row.ownerId !== item.ownerId
      )
        throw Error("退款与原单不符");
      await this.removeCashFlow(id);
    });
  }
  async removeCashFlow(id: string) {
    return this.transaction("rw", this.flowTables, async () => {
      const old = await this.cashFlows.get(id);
      if (!old) return;
      if (
        poolFlow(old) ||
        feeSource(old) ||
        isAutomatic(old) ||
        id.startsWith("resale:")
      )
        throw Error("请通过原记录撤销");
      if (old.category === "refund" && old.linkedItemId)
        await this.refundVoids.put(true, "refund:" + id);
      await this.applyFlow(old);
      await this.cashFlows.delete(id);
    });
  }
  // A declined automatic debit is retryable. Only catch pre-write domain
  // errors for a single slot. Storage errors still abort the entire scan.
  async settleDue(
    flows: CashFlowRecord[],
    planned: Posting[],
    cash: CashFlowRecord[],
  ) {
    return this.transaction(
      "rw",
      [this.cashFlows, ...this.balanceTables],
      async () => {
        if (flows.some((f) => f.category === "refund" && f.linkedItemId))
          throw Error("请通过原单退款");
        const pending = new Set<string>();
        const accepted: CashFlowRecord[] = [];
        const match = salaryMatches(cash, flows);
        const receipts = new Map(planned.map((p) => [p.periodKey, p]));
        for (const f of flows) {
          const manual = match(f);
          if (manual === null) {
            pending.add(f.periodKey!);
            continue;
          }
          if (manual) {
            const receipt = receipts.get(f.periodKey!);
            if (receipt?.kind !== "salary") throw Error("工资期次不一致");
            receipt.manualFlowId = manual.id;
            await this.cashFlows.put({
              ...manual,
              periodKey: receipt.periodKey,
            });
            continue;
          }
          try {
            await this.applyFlow(undefined, f);
          } catch (e) {
            if (!(e instanceof UnavailableBalance)) throw e;
            pending.add(f.periodKey!);
            continue;
          }
          accepted.push(f);
        }
        await this.cashFlows.bulkAdd(accepted);
        return pending;
      },
    );
  }
  // Period receipts, automatic flows and their wallet movements share one commit.
  async addPostedFlows(flows: CashFlowRecord[]) {
    return this.transaction(
      "rw",
      [this.cashFlows, ...this.balanceTables],
      async () => {
        if (flows.some((f) => f.category === "refund" && f.linkedItemId))
          throw Error("请通过原单退款");
        for (const flow of flows) await this.applyFlow(undefined, flow);
        await this.cashFlows.bulkAdd(flows);
      },
    );
  }
  async replaceItemWithCharge(
    item: ItemRecord,
    posting: Posting,
    flow: CashFlowRecord,
  ) {
    return this.transaction(
      "rw",
      [...this.itemWriteTables, this.postings],
      async () => {
        if ((await this.linkedRefunds(item.id)).length)
          throw Error("请先撤销该笔退款后再关联");
        await updateCategories(this.categoryAffinity, [item], []);
        await updateAffinity(this.tagAffinity, [item], []);
        await this.swapItemAndFlow(item, undefined, undefined, flow);
        await this.items.delete(item.id);
        await this.postings.add(posting);
        await this.cashFlows.add(flow);
      },
    );
  }
  async restoreItemFromCharge(
    item: ItemRecord,
    postingKey: string,
    flow: CashFlowRecord,
  ) {
    return this.transaction(
      "rw",
      [...this.itemWriteTables, this.postings],
      async () => {
        await this.swapItemAndFlow(undefined, item, flow, undefined);
        await this.postings.delete(postingKey);
        await this.cashFlows.delete(flow.id);
        await this.items.add(item);
        await updateCategories(this.categoryAffinity, [], [item]);
        await updateAffinity(this.tagAffinity, [], [item]);
      },
    );
  }
  async saveCashFlow(value: CashFlowRecord | LocalInput<CashFlowRecord>) {
    await this.transaction("rw", this.flowTables, async () => {
      const { baseCurrency } = await this.preferences();
      const row = cashFlowSchema.parse(withBase(value, baseCurrency));
      const old = await this.cashFlows.get(row.id);
      if (
        poolFlow(row) ||
        feeSource(row) ||
        isAutomatic(row) ||
        (old && (poolFlow(old) || feeSource(old) || isAutomatic(old)))
      )
        throw Error("自动流水需通过对应计划修改");
      if (row.id.startsWith("resale:")) throw Error("请编辑卖出物品");
      const item = row.linkedItemId
        ? await this.items.get(row.linkedItemId)
        : undefined;
      if (!(await this.owners.get(row.ownerId)) || (row.linkedItemId && !item))
        throw Error("关联记录不存在");
      if (row.baseCurrency !== baseCurrency) throw Error("主币种不符");
      if (old?.category === "refund" && old.linkedItemId) {
        if (
          row.category === "refund" &&
          row.linkedItemId === old.linkedItemId &&
          row.ownerId === old.ownerId &&
          row.amountCents === old.amountCents &&
          row.date === old.date &&
          row.potBalanceId === old.potBalanceId &&
          sameLock(row, old)
        )
          return;
        throw Error("退款流水已存在，请先撤销原记录");
      }
      if (row.category === "refund" && item) {
        if (
          old ||
          (await this.items.get(row.id)) ||
          (await this.refundVoids.get("refund:" + row.id))
        )
          throw Error("流水编号已使用或退款已撤销");
        const { error } = itemRefunds(item, [
          ...(await this.linkedRefunds(item.id)),
          row,
        ]);
        if (error) throw Error(error);
      }
      await this.applyFlow(old, row);
      await this.cashFlows.put(row);
    });
  }
  saveHolding(value: HoldingRecord) {
    const row = holdingSchema.parse(value);
    return this.transaction(
      "rw",
      this.holdings,
      this.marketChecks,
      async () => {
        const old = await this.holdings.get(row.id);
        if (old && row.updatedAt <= old.updatedAt) throw Error("持仓已更新");
        if (old && !sameInstrument(old, row)) {
          await this.marketChecks.delete(quoteKey(row.id));
          await this.holdings.put(withoutQuote(row));
          return;
        }
        if ((old?.latestCloseDate ?? "") > (row.latestCloseDate ?? ""))
          throw Error("持仓已更新");
        // A later form save timestamp does not make a stale quote current.
        if (
          old?.latestCloseDate &&
          old.latestCloseDate === row.latestCloseDate
        ) {
          if (
            old.latestClose !== row.latestClose ||
            old.closeSource !== row.closeSource ||
            old.previousClose !== row.previousClose
          )
            throw Error("持仓已更新");
          row.checkedThrough = old.checkedThrough;
        }
        await this.holdings.put(row);
      },
    );
  }
  captureNetWorth(date: string) {
    return this.transaction(
      "rw",
      [
        this.settings,
        this.items,
        this.cashFlows,
        this.fxCache,
        this.holdings,
        ...this.balanceTables,
        this.netWorthSnapshots,
      ],
      async () => {
        const { baseCurrency } = await this.preferences();
        const items = await this.items.toArray();
        const flows = await this.cashFlows.toArray();
        const rates: Rates = {};
        for (const fx of await this.fxCache.toArray()) {
          if (fx.baseCurrency === baseCurrency && fx.date <= date)
            rates[fx.currency] = fx.rateToBase;
        }
        const wallet = await this.walletTotals(rates, baseCurrency);
        const cash = cashSource(
          wallet.accounts.size
            ? 0
            : cashFlowSummary(items, flows, "0001-01-01", date).netCents,
          wallet,
        );
        if (cash.amount === null) throw Error("卡包缺少汇率，无法计算净资产");
        const row = snapshot(
          date,
          cash.amount,
          items,
          await this.holdings.toArray(),
          rates,
          baseCurrency,
        );
        if (cash.source === "wallet") row.cashSource = "wallet";
        await this.saveSnapshot(row);
        return row;
      },
    );
  }
  async saveSnapshot(value: NetWorthSnapshotRecord) {
    await this.netWorthSnapshots.put(snapshotSchema.parse(value));
  }
  async saveCategory(value: CategoryRecord) {
    const row = categorySchema.parse(value);
    if (row.builtin || builtins.some((c) => c.id === row.id))
      throw new Error("不可覆盖内置分类");
    await this.categories.put(row);
  }
  removeCategory(id: string) {
    return this.deleteCategory(id, false);
  }
  moveToOtherAndRemove(id: string) {
    return this.deleteCategory(id, true);
  }
  private async deleteCategory(id: string, moveItems: boolean) {
    await this.transaction("rw", this.itemWriteTables, async () => {
      if ((await this.categories.get(id))?.builtin)
        throw new Error("不可删除内置分类");
      const items = this.items.where("categoryId").equals(id);
      if (moveItems) {
        if (!(await this.categories.get("other"))?.builtin)
          throw new Error("缺少其他分类");
        const before = await items.toArray();
        await updateAffinity(
          this.tagAffinity,
          before,
          before.map((i) => ({ ...i, categoryId: "other" })),
        );
        await updateCategories(this.categoryAffinity, before, []);
        await items.modify({ categoryId: "other" });
        await this.pools
          .where("categoryId")
          .equals(id)
          .modify({ categoryId: "other" });
        await this.charges
          .where("categoryId")
          .equals(id)
          .modify({ categoryId: "other" });
      } else if (
        (await items.first()) ||
        (await this.pools.where("categoryId").equals(id).first()) ||
        (await this.charges.where("categoryId").equals(id).first())
      ) {
        throw new Error("分类仍有物品");
      }
      await this.categories.delete(id);
    });
  }
  async reorderCategories(ids: readonly string[]) {
    const order = new Map(
      ids.map((id, index) => [id, builtins.length + index]),
    );
    await this.transaction("rw", this.categories, async () => {
      const custom = await this.categories.filter((c) => !c.builtin).toArray();
      if (order.size !== ids.length || custom.length !== ids.length)
        throw new Error("分类列表无效或已改变");
      const rows = custom.map((category) => {
        const position = order.get(category.id);
        if (position === undefined) throw new Error("分类列表无效或已改变");
        return { ...category, order: position };
      });
      await this.categories.bulkPut(rows);
    });
  }
  async saveItem(value: ItemRecord | LocalInput<ItemRecord>) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const { baseCurrency } = await this.preferences();
      const row = itemSchema.parse(withBase(value, baseCurrency));
      if (row.status === "active" && row.infrequentPeriods) {
        row.infrequentPeriods = boundedPeriods(
          row.infrequentPeriods,
          row.purchaseDate,
          localDay(new Date()),
          false,
        );
      }
      if (!(await this.categories.get(row.categoryId)))
        throw new Error("分类不存在");
      if (!(await this.owners.get(row.ownerId))) throw Error("归属不存在");
      const old = await this.items.get(row.id);
      await updateCategories(this.categoryAffinity, old ? [old] : [], [row]);
      await updateAffinity(this.tagAffinity, old ? [old] : [], [row]);
      if (row.baseCurrency !== baseCurrency) throw Error("主币种不符");
      if (old) {
        const refunds = await this.linkedRefunds(row.id);
        if (refunds.length) {
          const { error } = itemRefunds(row, refunds);
          if (error) throw Error(error);
        }
      }
      await this.applyPayment(old, row);
      await this.items.put(row);
      const flow = sale(row);
      if (flow) await this.cashFlows.put(flow);
      else if (old?.status === "sold")
        await this.cashFlows.delete(saleId(row.id));
      return row;
    });
  }
  markConsumableFinished(id: string, date: string) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const row = await this.items.get(id);
      if (row?.itemKind !== "consumable" || date > localDay(new Date()))
        throw Error("消耗品或用完日期无效");
      if (row.status === "finished" && row.finishedDate === date) return row;
      if (row.status !== "active") throw Error("消耗品已用完");
      const done = itemSchema.parse({
        ...row,
        status: "finished",
        finishedDate: date,
        updatedAt: Math.max(Date.now(), row.updatedAt + 1),
      });
      await this.saveItem(done);
      return done;
    });
  }
  // One successor per batch. A retry after a lost receipt finds the same row.
  reorderConsumable(
    id: string,
    overrides: Partial<
      Pick<
        ItemRecord,
        "purchasePrice" | "quantity" | "channel" | "note" | "fxRateToBase"
      >
    > = {},
  ) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const source = await this.items.get(id);
      if (source?.itemKind !== "consumable") throw Error("找不到消耗品");
      const existing = await this.items
        .where("reorderedFrom")
        .equals(id)
        .first();
      if (existing) {
        if (
          Object.entries(overrides).some(
            ([key, value]) => Reflect.get(existing, key) !== value,
          )
        )
          throw Error("已复购，请刷新后核对");
        return existing;
      }
      const {
        name,
        categoryId,
        ownerId,
        tags,
        channel,
        imageDataUrl,
        objectClass,
        storeName,
        skuSpec,
        currency,
        fxRateToBase,
        baseCurrency,
        purchasePrice,
        quantity,
        sourceUrl,
      } = source;
      const now = Date.now();
      const purchaseDate = localDay(new Date(now));
      const cached = await this.fxCache.get([currency, baseCurrency]);
      const next = itemSchema.parse({
        name,
        categoryId,
        ownerId,
        tags,
        channel,
        imageDataUrl,
        objectClass,
        storeName,
        skuSpec,
        currency,
        fxRateToBase:
          cached && cached.date <= purchaseDate
            ? cached.rateToBase
            : fxRateToBase,
        baseCurrency,
        purchasePrice,
        quantity,
        sourceUrl,
        ...overrides,
        id: crypto.randomUUID(),
        itemKind: "consumable",
        status: "active",
        reorderedFrom: id,
        purchaseDate,
        createdAt: now,
        updatedAt: now,
      });
      await this.saveItem(next);
      return next;
    });
  }
  removeItem(id: string) {
    return this.transaction("rw", this.itemWriteTables, async () => {
      const old = await this.items.get(id);
      if (!old) return;
      if ((await this.linkedRefunds(id)).length)
        throw Error("请先撤销原单退款");
      await updateCategories(this.categoryAffinity, [old], []);
      await updateAffinity(this.tagAffinity, [old], []);
      await this.cashFlows.delete(saleId(id));
      await this.cashFlows
        .where("linkedItemId")
        .equals(id)
        .modify({ linkedItemId: undefined });
      await this.applyPayment(old);
      await this.items.delete(id);
    });
  }
  async exportBackup(includeSalary = false) {
    return JSON.stringify(await this.backupSnapshot(includeSalary, false));
  }
  async prepareFullBackup() {
    const data = await this.backupSnapshot(true, true);
    if (data.version !== 9) throw Error("备份版本无效");
    const names = new Map(data.accounts.map((a) => [a.id, a.name]));
    return {
      images: data.cardArt!.map(({ accountId }) => ({
        accountId,
        name: names.get(accountId)!,
      })),
      warning:
        "确认导出完整明文备份？文件包含薪资和财务数据、账户、尾号、余额及所列卡面，请妥善保管。",
      async export(confirmed: boolean) {
        if (confirmed !== true) throw Error("未确认隐私风险");
        return JSON.stringify(data);
      },
    };
  }
  private backupSnapshot(includeSalary: boolean, includeArt: boolean) {
    return this.transaction("r", this.tables, async () => {
      const flows = await this.cashFlows.toArray();
      const sensitive =
        !!(await this.profiles.count()) ||
        !!(await this.payRuns.count()) ||
        flows.some(salaryFlow);
      const redact = !includeSalary && sensitive;
      // Salary can propagate through any transfer. Omit the entire wallet
      // and its bindings together when excluding sensitive salary records.
      const wallet = redact
        ? {
            accounts: [],
            pots: [],
            potBalances: [],
            transfers: [],
            adjustments: [],
          }
        : await this.walletSnapshot();
      function detach<T extends { potBalanceId?: string }>(r: T) {
        if (!redact) return r;
        const copy = { ...r };
        delete copy.potBalanceId;
        if ("resalePotId" in copy) Reflect.deleteProperty(copy, "resalePotId");
        return copy;
      }
      return checkedBackup(
        {
          cashFlows: redact
            ? flows.filter((f) => !salaryFlow(f) && !feeSource(f)).map(detach)
            : flows,
          holdings: await this.holdings.toArray(),
          netWorthSnapshots: redact
            ? []
            : await this.netWorthSnapshots.toArray(),
          fxCache: await this.fxCache.toArray(),
          version: 9,
          pools: (await this.pools.toArray()).map((pool) => {
            if (redact)
              for (const row of pool.topUps) {
                delete row.accountId;
                delete row.potId;
              }
            return pool;
          }),
          ...wallet,
          ...(includeArt && { cardArt: await this.cardArt.toArray() }),
          engine: {
            redacted: redact,
            containsSalary: includeSalary && sensitive,
            charges: (await this.charges.toArray()).map(detach),
            profiles: includeSalary ? await this.profiles.toArray() : [],
            payRuns: includeSalary ? await this.payRuns.toArray() : [],
            postings: (await this.postings.toArray()).filter(
              (p) => includeSalary || p.kind === "charge",
            ),
          },
          owners: await this.listOwners(),
          categoryAffinity: await this.categoryAffinity.toArray(),
          tagAffinity: await this.tagAffinity.toArray(),
          exportedAt: new Date().toISOString(),
          items: (await this.items.toArray()).map(detach),
          categories: await this.categories.toArray(),
          settings: await this.preferences(),
        },
        "export",
      );
    });
  }
  previewBackup(json: string) {
    const snapshot = parseBackup(json);
    return {
      exportedAt: snapshot.version === 1 ? null : snapshot.exportedAt,
      containsSalary:
        "engine" in snapshot
          ? snapshot.engine.containsSalary
          : snapshot.cashFlows.some(salaryFlow),
      redacted: "engine" in snapshot && snapshot.engine.redacted,
      itemCount: snapshot.items.length,
      cashFlowCount: snapshot.cashFlows.length,
      poolCount: "pools" in snapshot ? snapshot.pools.length : 0,
      chargeCount: "engine" in snapshot ? snapshot.engine.charges.length : 0,
      holdingCount: snapshot.holdings.length,
      ownerCount: snapshot.owners.length,
      tagCount: new Set(snapshot.items.flatMap((i) => i.tags)).size,
      categoryCount: snapshot.categories.length,
    };
  }
  async importBackup(json: string) {
    const snapshot = parseBackup(json);
    const art: CardArt[] = [];
    if ("accounts" in snapshot)
      for (const { accountId, image } of snapshot.cardArt ?? []) {
        try {
          const card = snapshot.accounts.find((row) => row.id === accountId);
          const crop = await encodeCardArt(image, (auto) => {
            if (!card) return;
            if (!card.cardFinish) card.cardFinish = auto;
            else if (auto.portraitProtected)
              card.cardFinish = {
                ...card.cardFinish,
                portraitProtected: true,
                normalStrength: 0,
              };
          });
          art.push({ accountId, image: crop });
        } catch {
          continue;
        }
      }
    // Let any write error escape the transaction so IndexedDB aborts all clears.
    await this.transaction("rw", this.tables, async () => {
      await this.categoryAffinity.clear();
      await this.pools.clear();
      if ("pools" in snapshot) await this.pools.bulkAdd(snapshot.pools);
      await this.restoreWallet("accounts" in snapshot ? snapshot : undefined);
      await this.cardArt.clear();
      await this.cardArt.bulkAdd(art);
      await this.marketChecks.clear();
      await this.cashFlows.clear();
      await this.cashFlows.bulkAdd(snapshot.cashFlows);
      await this.holdings.clear();
      await this.holdings.bulkAdd(snapshot.holdings);
      await this.netWorthSnapshots.clear();
      await this.netWorthSnapshots.bulkAdd(snapshot.netWorthSnapshots);
      await this.fxCache.clear();
      await this.fxCache.bulkAdd(snapshot.fxCache);
      await this.charges.clear();
      await this.profiles.clear();
      await this.payRuns.clear();
      await this.postings.clear();
      if ("engine" in snapshot) {
        await this.charges.bulkAdd(snapshot.engine.charges);
        await this.profiles.bulkAdd(snapshot.engine.profiles);
        await this.payRuns.bulkAdd(snapshot.engine.payRuns);
        await this.postings.bulkAdd(snapshot.engine.postings);
      }
      await this.tagAffinity.clear();
      await this.owners.clear();
      await this.owners.bulkAdd(snapshot.owners);
      await this.items.clear();
      await this.categories.clear();
      await this.settings.clear();
      await this.categories.bulkAdd(snapshot.categories);
      await this.items.bulkAdd(snapshot.items);
      await this.settings.add(snapshot.settings, "app");
      // Recompute derived counts even if the optional exported cache is stale.
      await updateCategories(this.categoryAffinity, [], snapshot.items);
      await updateAffinity(this.tagAffinity, [], snapshot.items);
    });
  }
}
export const library = new Library();
