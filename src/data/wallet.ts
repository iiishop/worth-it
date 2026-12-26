import { type CardArt, readableArt, encodeCardArt } from "../services/cardArt";
import Dexie, { type Table } from "dexie";
import { z } from "zod";
import {
  accountSchema,
  potSchema,
  balanceSchema,
  transferSchema,
  transferInput,
  adjustmentSchema,
  type Currency,
  type AccountRecord,
  type PotRecord,
  type PotBalanceRecord,
  type TransferRecord,
  type AdjustmentRecord,
} from "../domain/accountModel";
import { quoteTransfer } from "../domain/accounts";
import type { ItemRecord } from "../domain/model";

type PaymentItem = ItemRecord & { isReceivedGift?: boolean };

export const walletFields = {
  accounts: z.array(accountSchema),
  pots: z.array(potSchema),
  potBalances: z.array(balanceSchema),
  transfers: z.array(transferSchema),
  adjustments: z.array(adjustmentSchema),
};
const snapshot = z.object(walletFields);
type WalletSnapshot = z.infer<typeof snapshot>;
export function validateWallet(data: WalletSnapshot, items: ItemRecord[]) {
  const { accounts, pots, potBalances, transfers, adjustments } = data;
  const cards = new Map(accounts.map((a) => [a.id, a]));
  const groups = new Map(pots.map((p) => [p.id, p]));
  const slots = new Map(potBalances.map((b) => [b.id, b]));
  const primary = pots.filter((p) => p.isPrimary);
  if (
    cards.size !== accounts.length ||
    groups.size !== pots.length ||
    slots.size !== potBalances.length ||
    new Set([...transfers, ...adjustments].map((r) => r.id)).size !==
      transfers.length + adjustments.length ||
    accounts.filter((a) => a.isDefault).length > 1 ||
    primary.length !== accounts.length ||
    new Set(primary.map((p) => p.accountId)).size !== accounts.length ||
    pots.some((p) => !cards.has(p.accountId)) ||
    new Set(potBalances.map((b) => b.potId)).size !== pots.length ||
    new Set(potBalances.map((b) => JSON.stringify([b.potId, b.currency])))
      .size !== slots.size ||
    items.some(
      (i) => i.potBalanceId && slots.get(i.potBalanceId)?.currency !== "CNY",
    ) ||
    adjustments.some((a) => !slots.has(a.potBalanceId))
  )
    throw Error("账户、口袋或余额引用无效");
  for (const row of potBalances) {
    const card = cards.get(groups.get(row.potId)?.accountId ?? "");
    if (!card || !validBalance(card, row.balanceCents)) throw Error("余额无效");
  }
  for (const t of transfers) {
    const from = slots.get(t.fromId),
      to = slots.get(t.toId);
    if (!from || !to || from === to) throw Error("转账引用无效");
    const quote = quoteTransfer(from.currency, to.currency, t);
    if (quote.debit !== t.debit || quote.fee !== t.financialCost)
      throw Error("转账金额不一致");
  }
}
function validBalance(card: AccountRecord, amount: number) {
  return (
    Number.isSafeInteger(amount) &&
    (card.archived ? amount === 0 : card.type === "credit" || amount >= 0)
  );
}
export class Wallet extends Dexie {
  declare cardArt: Table<CardArt, string>;
  async setCardArt(accountId: string, source: Blob | null) {
    const image = source && (await encodeCardArt(source));
    await this.transaction("rw", this.accounts, this.cardArt, async () => {
      if (!(await this.accounts.get(accountId))) throw Error("账户不存在");
      if (image) await this.cardArt.put({ accountId, image });
      else await this.cardArt.delete(accountId);
    });
  }
  async cardFace(accountId: string) {
    const [card, art] = await this.transaction(
      "r",
      this.accounts,
      this.cardArt,
      async () =>
        Promise.all([
          this.accounts.get(accountId),
          this.cardArt.get(accountId),
        ]),
    );
    if (!card) throw Error("账户不存在");
    return {
      themeToken: card.themeToken,
      ...(art && (await readableArt(art.image)) && { image: art.image }),
    };
  }
  declare accounts: Table<AccountRecord, string>;
  declare pots: Table<PotRecord, string>;
  declare potBalances: Table<PotBalanceRecord, string>;
  declare transfers: Table<TransferRecord, string>;
  declare adjustments: Table<AdjustmentRecord, string>;
  protected get balanceTables() {
    return [this.accounts, this.pots, this.potBalances];
  }
  private get movementTables() {
    return [...this.balanceTables, this.transfers, this.adjustments];
  }
  protected async walletSnapshot(): Promise<WalletSnapshot> {
    return {
      accounts: await this.accounts.toArray(),
      pots: await this.pots.toArray(),
      potBalances: await this.potBalances.toArray(),
      transfers: await this.transfers.toArray(),
      adjustments: await this.adjustments.toArray(),
    };
  }
  protected async restoreWallet(data?: WalletSnapshot) {
    for (const table of this.movementTables) await table.clear();
    if (data) {
      await this.accounts.bulkAdd(data.accounts);
      await this.pots.bulkAdd(data.pots);
      await this.potBalances.bulkAdd(data.potBalances);
      await this.transfers.bulkAdd(data.transfers);
      await this.adjustments.bulkAdd(data.adjustments);
    }
  }
  createAccount(
    input: AccountRecord,
    currency: Currency,
    balanceCents: number,
  ) {
    return this.transaction("rw", this.balanceTables, async () => {
      const card = accountSchema.parse(input);
      if (card.archived || !validBalance(card, balanceCents))
        throw Error("初始余额无效");
      if (card.isDefault)
        await this.accounts
          .filter((a) => a.isDefault)
          .modify({ isDefault: false });
      await this.accounts.add(card);
      const potId = crypto.randomUUID();
      await this.pots.add({
        id: potId,
        accountId: card.id,
        name: "主余额",
        defaultApyBps: 0,
        interestMode: "none",
        isPrimary: true,
        order: 0,
      });
      return this.addCurrency(potId, currency, balanceCents);
    });
  }
  createPot(input: PotRecord, currency: Currency, balanceCents: number) {
    return this.transaction("rw", this.balanceTables, async () => {
      const pot = potSchema.parse(input);
      if (pot.isPrimary) throw Error("已有主口袋");
      await this.pots.add(pot);
      return this.addCurrency(pot.id, currency, balanceCents);
    });
  }
  addCurrency(
    potId: string,
    currency: Currency,
    balanceCents: number,
    apyBpsOverride?: number,
  ) {
    return this.transaction("rw", this.balanceTables, async () => {
      const pot = await this.pots.get(potId);
      const card = pot && (await this.accounts.get(pot.accountId));
      if (!card || card.archived || !validBalance(card, balanceCents))
        throw Error("账户或初始余额无效");
      const slot = balanceSchema.parse({
        id: crypto.randomUUID(),
        potId,
        currency,
        balanceCents,
        apyBpsOverride,
        updatedAt: Date.now(),
      });
      await this.potBalances.add(slot);
      return slot;
    });
  }
  private async slot(id: string) {
    const row = await this.potBalances.get(id);
    const pot = row && (await this.pots.get(row.potId));
    const card = pot && (await this.accounts.get(pot.accountId));
    if (!row || !card || card.archived) throw Error("账户已归档或余额槽不存在");
    return { row, card };
  }
  private async move(id: string, delta: number, currency?: Currency) {
    const { row, card } = await this.slot(id);
    if (currency && row.currency !== currency) throw Error("账户币种不一致");
    const balanceCents = row.balanceCents + z.int().parse(delta);
    if (!validBalance(card, balanceCents)) throw Error("余额不足或超出范围");
    await this.potBalances.update(id, { balanceCents, updatedAt: Date.now() });
  }
  // Caller owns the ledger write in this same Dexie transaction.
  protected async applyPayment(previous?: PaymentItem, current?: PaymentItem) {
    // A gift has no payment leg, even if an old slot or reference price remains.
    const old = previous?.isReceivedGift ? undefined : previous;
    const next = current?.isReceivedGift ? undefined : current;
    const before = old?.potBalanceId,
      after = next?.potBalanceId;
    if (before && before === after) {
      const delta = old.purchasePrice - next!.purchasePrice;
      if (delta) await this.move(before, delta, "CNY");
      return;
    }
    if (before) await this.move(before, old.purchasePrice, "CNY");
    if (after) await this.move(after, -next.purchasePrice, "CNY");
  }
  transfer(value: z.input<typeof transferInput>) {
    return this.transaction("rw", this.movementTables, async () => {
      const t = transferInput.parse(value);
      const existing = await this.transfers.get(t.id);
      if (existing) {
        const { debit, financialCost, createdAt, reversedAt, ...request } =
          existing;
        if (JSON.stringify(request) !== JSON.stringify(t))
          throw Error("转账编号冲突");
        return existing;
      }
      if (t.fromId === t.toId || (await this.adjustments.get(t.id)))
        throw Error("转账目标或编号无效");
      const from = await this.slot(t.fromId),
        to = await this.slot(t.toId);
      const q = quoteTransfer(from.row.currency, to.row.currency, t);
      const record = {
        ...t,
        debit: q.debit,
        financialCost: q.fee,
        createdAt: Date.now(),
      };
      await this.move(t.fromId, -q.debit);
      await this.move(t.toId, t.received);
      await this.transfers.add(record);
      return record;
    });
  }
  reconcileBalance(
    potBalanceId: string,
    actual: number,
    note = "",
    expected?: number,
  ) {
    return this.transaction("rw", this.movementTables, async () => {
      const { row } = await this.slot(potBalanceId);
      if (expected !== undefined && expected !== row.balanceCents)
        throw Error("余额已改变，请重新核对");
      const delta = z.int().parse(actual) - row.balanceCents;
      if (!delta) return null;
      const record = adjustmentSchema.parse({
        id: crypto.randomUUID(),
        potBalanceId,
        actual,
        delta,
        note,
        createdAt: Date.now(),
      });
      if (await this.transfers.get(record.id)) throw Error("流水编号冲突");
      await this.move(potBalanceId, delta);
      await this.adjustments.add(record);
      return record;
    });
  }
  reverseMovement(id: string) {
    return this.transaction("rw", this.movementTables, async () => {
      const record =
        (await this.transfers.get(id)) ?? (await this.adjustments.get(id));
      if (!record) throw Error("流水不存在");
      if (record.reversedAt !== undefined) return;
      const reversedAt = Date.now();
      if ("fromId" in record) {
        await this.move(record.toId, -record.received);
        await this.move(record.fromId, record.debit);
        await this.transfers.update(id, { reversedAt });
      } else {
        await this.move(record.potBalanceId, -record.delta);
        await this.adjustments.update(id, { reversedAt });
      }
    });
  }
}
