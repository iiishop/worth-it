import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { Library } from "../src/data/library";
import { durableCost } from "../src/domain/durableCost";
import { plusDays } from "../src/domain/civil";
import { alignMinor } from "../src/domain/startupCost";
import { item } from "./item";
const date = (n: number) => plusDays(item.purchaseDate, n);
const query = (n: number) =>
  ({
    ownerScope: { ownerId: "self" },
    baseCurrency: "CNY",
    asOfDate: date(n),
  }) as const;
it("preserves a balanced sale across days", async () => {
  const db = new Library(crypto.randomUUID());
  try {
    await db.initialize();
    await db.saveItem({
      ...item,
      purchasePrice: 800000,
      status: "sold",
      soldDate: date(365),
      resalePrice: 400000,
    });
    const items = await db.items.toArray(),
      flows = await db.cashFlows.toArray();
    expect(flows.map((x) => x.id)).toEqual(["resale:a"]);
    expect(durableCost(query(364), items, flows).rawMinor).toBeGreaterThan(0);
    for (let n = 365; n <= 1095; n++) {
      const row = durableCost(query(n), items, flows);
      expect(row).toMatchObject({
        state: "known_zero",
        rawMinor: 0,
        displayMinor: 0,
        gaps: [],
      });
      const [purchase, sale] = row.sources;
      expect(purchase.rawMinor).toBe(-sale.rawMinor);
      expect(purchase.remainingMinor).toBe(-sale.remainingMinor);
    }
  } finally {
    await db.delete();
  }
});
it("retains actual one cent differences on both sides", () => {
  for (const delta of [-1, 1]) {
    const row = durableCost(
      query(366),
      [
        {
          ...item,
          purchasePrice: 800000,
          status: "sold",
          soldDate: date(365),
          resalePrice: 400000 + delta,
        },
      ],
      [],
    );
    expect(row.state).toBe("ready");
    expect(Math.sign(row.rawMinor)).toBe(-delta);
    expect(row.displayMinor).toBe(0);
  }
});
it("replays signed daily balances and allocates across four groups", () => {
  const old = {
    ...item,
    purchasePrice: 800000,
    status: "sold" as const,
    soldDate: date(1460),
    resalePrice: 200000,
  };
  let balance = 800000;
  for (let n = 0; n <= 1510; n++) {
    if (n === 1460) balance -= 200000;
    const next = balance * Math.pow(0.5, 1 / 365);
    const row = durableCost(query(n), [old], []);
    expect(row.rawMinor).toBeCloseTo(balance - next, 7);
    expect(row.sources.reduce((s, r) => s + r.remainingMinor, 0)).toBeCloseTo(
      next,
      6,
    );
    const groups = [
      row.sources,
      [{ rawMinor: 0.23 }],
      [{ rawMinor: -0.64 }],
      [{ rawMinor: 0.9 }],
    ];
    const buckets = alignMinor(
      groups.map((g) => ({ rawMinor: g.reduce((s, r) => s + r.rawMinor, 0) })),
    );
    expect(
      buckets
        .flatMap((b, i) => alignMinor(groups[i], b.displayMinor))
        .reduce((s, r) => s + r.displayMinor, 0),
    ).toBe(Math.round(balance - next + 0.49));
    balance = next;
  }
});

it("nets split same-day purchases before decay without losing smaller, older amounts", () => {
  const split = [
    { ...item, id: "one", purchasePrice: 1 },
    { ...item, id: "two", purchasePrice: 2 },
    {
      ...item,
      id: "credit",
      purchasePrice: 0,
      status: "sold" as const,
      soldDate: date(0),
      resalePrice: 3,
    },
  ];
  for (const n of [1, 13, 365, 366, 730]) {
    const zero = durableCost(query(n), split, []);
    expect(zero).toMatchObject({
      rawMinor: 0,
      displayMinor: 0,
      state: "known_zero",
    });
    expect(zero.sources).toHaveLength(4);
    const tiny = {
      ...item,
      id: "old",
      purchasePrice: 1,
      purchaseDate: date(-365 * 50),
    };
    const result = durableCost(query(n), [...split, tiny], []);
    expect(result.state).toBe("ready");
    expect(result.rawMinor).toBe(durableCost(query(n), [tiny], []).rawMinor);
    expect(result.rawMinor).toBeGreaterThan(0);
    expect(result.rawMinor).toBeLessThan(1e-16);
  }
});
