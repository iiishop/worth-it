import {
  sameFinish,
  type CardFinishConfig,
} from "../graphics/cardMaterialPreset";
import { ZodError } from "zod";
import { computeDailyPassiveInterest } from "../domain/accounts";
import type { Rates } from "../domain/currency";
import { encodeCardArt } from "../services/cardArt";
import type { Library } from "./library";
import {
  accountSchema,
  balanceSchema,
  potSchema,
  type AccountRecord,
  type PotRecord,
  type PotBalanceRecord,
} from "../domain/accountModel";

function current<T extends AccountRecord | PotRecord | PotBalanceRecord>(
  row: T | undefined,
  expected: T,
) {
  if (
    !row ||
    (Object.keys({ ...expected, ...row }) as (keyof T)[]).some((k) =>
      k === "cardFinish"
        ? !sameFinish(
            (row as AccountRecord).cardFinish,
            (expected as AccountRecord).cardFinish,
          )
        : row[k] !== expected[k],
    )
  )
    throw Error("资料已更新，请关闭后重新打开");
  return row;
}
async function available(db: Library, id: string) {
  const card = await db.accounts.get(id);
  if (!card || card.archived) throw Error("账户不可用");
}
async function planned(db: Library, ids: Set<string>) {
  const linked = (r: { potBalanceId?: string }) =>
    !!r.potBalanceId && ids.has(r.potBalanceId);
  return (
    (await db.charges.filter((r) => !r.deletedAt && linked(r)).first()) ||
    (await db.profiles.filter(linked).first()) ||
    (await db.payRuns.filter((r) => !r.confirmed && linked(r)).first())
  );
}
type CardChange =
  | Partial<
      Pick<
        AccountRecord,
        "type" | "name" | "themeToken" | "last4" | "archived" | "cardFinish"
      >
    >
  | "default"
  | "up"
  | "down";
export function changeCard(
  db: Library,
  expected: AccountRecord,
  change: CardChange,
) {
  return db.transaction(
    "rw",
    [...db.balanceTables, db.charges, db.profiles, db.payRuns],
    async () => {
      const rows = await db.accounts.orderBy("order").toArray();
      const card = current(
        rows.find((r) => r.id === expected.id),
        expected,
      );
      if (change === "up" || change === "down") {
        const i = rows.indexOf(card),
          j = i + (change === "up" ? -1 : 1);
        if (!rows[j]) return;
        [rows[i], rows[j]] = [rows[j], rows[i]];
        await db.accounts.bulkPut(
          rows.map((r, order) => accountSchema.parse({ ...r, order })),
        );
        return;
      }
      const next = accountSchema.parse({
        ...card,
        ...(change === "default" ? { isDefault: true } : change),
      });
      if (next.archived) {
        if (change === "default") throw Error("请先恢复账户");
        next.isDefault = false;
      }
      const pots = await db.pots
        .where("accountId")
        .equals(card.id)
        .primaryKeys();
      const slots = await db.potBalances.where("potId").anyOf(pots).toArray();
      if (next.archived && slots.some((r) => r.balanceCents !== 0))
        throw Error("请先将全部余额清零");
      if (next.archived && (await planned(db, new Set(slots.map((r) => r.id)))))
        throw Error("请先解除工资或扣费计划关联");
      if (next.type !== "credit" && slots.some((r) => r.balanceCents < 0))
        throw Error("有欠款，只能使用信用卡");
      if (next.isDefault)
        await db.accounts
          .filter((r) => r.isDefault)
          .modify({ isDefault: false });
      await db.accounts.put(next);
      const other = rows.find((r) => !r.archived && r.id !== card.id);
      if (card.isDefault && next.archived && other)
        await db.accounts.update(other.id, { isDefault: true });
      if (!next.archived && !other && !next.isDefault)
        await db.accounts.update(card.id, { isDefault: true });
    },
  );
}
export function changePot(
  db: Library,
  expected: PotRecord,
  patch: Pick<PotRecord, "name" | "defaultApyBps" | "interestMode">,
  primary: boolean,
) {
  return checkedWalletWrite(db, async () => {
    const pot = current(await db.pots.get(expected.id), expected);
    await available(db, pot.accountId);
    if (primary)
      await db.pots
        .where("accountId")
        .equals(pot.accountId)
        .modify({ isPrimary: false });
    await db.pots.put(
      potSchema.parse({
        ...pot,
        ...patch,
        isPrimary: primary || pot.isPrimary,
      }),
    );
  });
}
export function removePot(db: Library, expected: PotRecord) {
  return db.transaction(
    "rw",
    [
      ...db.balanceTables,
      db.cashFlows,
      db.items,
      db.transfers,
      db.adjustments,
      db.charges,
      db.profiles,
      db.payRuns,
    ],
    async () => {
      const pot = current(await db.pots.get(expected.id), expected);
      await available(db, pot.accountId);
      if (pot.isPrimary) throw Error("主口袋不能删除");
      const rows = await db.potBalances.where("potId").equals(pot.id).toArray();
      if (rows.some((r) => r.balanceCents !== 0))
        throw Error("请先将全部余额清零");
      const ids = new Set(rows.map((r) => r.id));
      const linked = (r: { potBalanceId?: string }) =>
        !!r.potBalanceId && ids.has(r.potBalanceId);
      if (
        (await planned(db, ids)) ||
        (await db.payRuns.filter(linked).first()) ||
        (await db.cashFlows.filter(linked).first()) ||
        (await db.items
          .filter(
            (r) =>
              linked(r) || (r.status === "sold" && r.resalePotId === pot.id),
          )
          .first()) ||
        (await db.transfers
          .filter((t) => ids.has(t.fromId) || ids.has(t.toId))
          .first()) ||
        (await db.adjustments.filter(linked).first())
      )
        throw Error("已有记录或计划关联，不能删除");
      await db.potBalances.bulkDelete([...ids]);
      await db.pots.delete(pot.id);
    },
  );
}
export function setRate(
  db: Library,
  expected: PotBalanceRecord,
  apyBpsOverride?: number,
) {
  return checkedWalletWrite(db, async () => {
    const slot = current(await db.potBalances.get(expected.id), expected);
    const pot = await db.pots.get(slot.potId);
    if (!pot) throw Error("口袋不存在");
    await available(db, pot.accountId);
    await db.potBalances.put(
      balanceSchema.parse({
        ...slot,
        apyBpsOverride,
        updatedAt: Math.max(Date.now(), slot.updatedAt + 1),
      }),
    );
  });
}

// Nested Library writes join this transaction. Read the saved preferences and
// rates here too: another window may have changed either since the form opened.
export function checkedWalletWrite<T>(db: Library, write: () => Promise<T>) {
  return db.transaction(
    "rw",
    [...db.balanceTables, db.settings, db.fxCache],
    async () => {
      const result = await write();
      const { baseCurrency } = await db.preferences();
      const rates: Rates = {};
      for (const row of await db.fxCache.toArray()) {
        if (row.baseCurrency === baseCurrency)
          rates[row.currency] = row.rateToBase;
      }
      const accounts = await db.accounts.toArray(),
        pots = await db.pots.toArray(),
        balances = await db.potBalances.toArray();
      try {
        await db.walletTotals(rates, baseCurrency);
        computeDailyPassiveInterest(
          accounts,
          pots,
          balances,
          rates,
          baseCurrency,
        );
      } catch (error) {
        if (error instanceof ZodError)
          throw Error("余额或预计利息超出计算范围，未保存，请调低金额或年化");
        throw error;
      }
      return result;
    },
  );
}

// Native inspection can outlive the editor. Keep it outside IndexedDB and
// check both the live editor and the persisted image just before replacing it.
export async function applyCardArt(
  db: Library,
  accountId: string,
  source: Blob | null,
  valid: () => boolean,
) {
  // A reset can leave the same empty image. Keep its revision outside backups.
  const key = "cardArt:" + accountId;
  const snapshot = () =>
    Promise.all([
      db.cardArt.get(accountId),
      db.marketChecks.get(key),
      db.accounts.get(accountId),
    ]);
  const [original, receipt, originalCard] = await db.transaction(
    "r",
    db.accounts,
    db.cardArt,
    db.marketChecks,
    snapshot,
  );
  if (!valid()) return;
  let cardFinish: CardFinishConfig | undefined;
  const image =
    source &&
    (await encodeCardArt(source, (value) => {
      cardFinish = value;
    }));
  await db.transaction(
    "rw",
    db.accounts,
    db.cardArt,
    db.marketChecks,
    async () => {
      await available(db, accountId);
      const [previous, currentReceipt, currentCard] = await snapshot();
      if (!valid()) return;
      if (
        !sameFinish(originalCard?.cardFinish, currentCard?.cardFinish) ||
        original?.image !== previous?.image ||
        receipt?.token !== currentReceipt?.token
      )
        throw Error("卡面已更新，请重新打开");
      await db.accounts.update(accountId, { cardFinish });
      if (image) await db.cardArt.put({ accountId, image });
      else await db.cardArt.delete(accountId);
      await db.marketChecks.put({
        key,
        token: crypto.randomUUID(),
        day: "art",
        startedAt: Date.now(),
      });
    },
  );
}
