import { expect, it } from "vitest";
import { item } from "./item";
import { ledgerMonth } from "../src/pages/ledgerModel";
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
