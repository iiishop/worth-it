import { expect, it } from "vitest";
import { item } from "./item";
import {
  ledgerMonth,
  todaySpending,
  ledgerAccounts,
  accountLabel,
} from "../src/pages/ledgerModel";
import { makeFlow, defaultSelection } from "../src/pages/flowDraft";
import { computeDailyLivingCost, summary } from "../src/domain/cost";

it("scopes days and balances by owner, month and tag while preserving both daily metrics", () => {
  const date = "2026-02-28";
  const rows = [
    { ...item, purchaseDate: date, tags: ["旅行"], purchasePrice: 2000 },
  ];
  const daily = () => [
    summary(rows, date).daily,
    computeDailyLivingCost(rows, 1, date).totalDailyLivingCents,
  ];
  expect(daily()).toEqual([2000, 2000]);
  const salary = makeFlow(
    {
      id: "s",
      date,
      ownerId: "self",
      note: "",
      tags: ["旅行"],
      selection: { ...defaultSelection, direction: "income" },
    },
    100000,
    item,
  );
  const loss = makeFlow(
    {
      id: "l",
      date,
      ownerId: "self",
      note: "",
      tags: ["旅行"],
      selection: { ...defaultSelection, direction: "non_living_outflow" },
    },
    5000,
    item,
  );
  const flows = [
    salary,
    loss,
    { ...salary, id: "p", ownerId: "partner" },
    { ...salary, id: "t", tags: [] },
    { ...loss, id: "old", date: "2026-01-31" },
  ];
  const model = ledgerMonth(rows, flows, "2026-02", date, {
    owner: "self",
    tag: "旅行",
  });
  expect(model.total).toEqual({
    incomeCents: 100000,
    livingCents: 2000,
    nonLivingCents: 5000,
    netCents: 93000,
  });
  expect(model.days).toEqual([
    { date, total: model.total, rows: [salary, loss, ...rows] },
  ]);
  expect(daily()).toEqual([2000, 2000]);
});

it("traces today's scoped purchases and signed recurring shares only", () => {
  const date = "2026-02-28";
  const lunch = {
    ...item,
    purchaseDate: date,
    tags: ["出行"],
    purchasePrice: 1800,
  };
  const charge: import("../src/domain/cashflow").CashFlowRecord = {
    id: "fee",
    ownerId: "self",
    date,
    tags: ["出行"],
    currency: "CNY",
    baseCurrency: "CNY",
    fxRateToBase: "1",
    direction: "living",
    category: "recurring",
    periodKey: "p",
    shareBps: 5000,
    amountCents: 2400,
  } as const;
  const refund = { ...charge, id: "refund", reversalOf: "fee" };
  const scope = { owner: "self", tag: "出行" };
  expect(
    todaySpending(
      [
        lunch,
        { ...lunch, ownerId: "partner" },
        { ...lunch, tags: [] },
        { ...lunch, purchasePrice: 0, isReceivedGift: true },
        { ...lunch, purchaseDate: "2026-02-27" },
      ],
      [charge],
      date,
      scope,
    ),
  ).toEqual({ rows: [charge, lunch], amount: 3000 });
  expect(todaySpending([lunch], [charge, refund], date, scope).amount).toBe(
    1800,
  );
});

it("only resolves a complete same-currency ledger account path", () => {
  const cards = [{ id: "bank", name: "远山", last4: "0311", archived: true }];
  const pots = [{ id: "p", name: "日常", accountId: "bank" }];
  const balances = [{ id: "b", potId: "p", currency: "CNY" as const }];
  const row = { potBalanceId: "b", currency: "CNY" as const };
  const index = ledgerAccounts(cards, pots, balances);
  expect(accountLabel(row, index)).toBe("远山 ••0311 · 日常 · CNY");
  expect(accountLabel({ ...row, potBalanceId: undefined }, index)).toBe(
    "只记账 · 未关联账户",
  );
  expect(accountLabel({ ...row, currency: "USD" }, index)).toBe(
    "关联账户不可用",
  );
  for (const broken of [
    ledgerAccounts([], pots, balances),
    ledgerAccounts(cards, [], balances),
    ledgerAccounts(cards, pots, []),
  ]) {
    expect(accountLabel(row, broken)).toBe("关联账户不可用");
  }
});
