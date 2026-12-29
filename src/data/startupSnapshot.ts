import type { Library } from "./library";

// Read once for all observation dates. Wallet movements and valuations are
// consequences of transactions, not additional purchases.
export function readStartupSnapshot(db: Library) {
  return db.transaction(
    "r",
    [db.items, db.cashFlows, db.postings, db.charges, db.pools, db.settings],
    async () => ({
      baseCurrency: (await db.preferences()).baseCurrency,
      items: await db.items.toArray(),
      flows: await db.cashFlows.toArray(),
      postings: await db.postings.toArray(),
      charges: await db.charges.toArray(),
      burnPools: await db.pools.toArray(),
    }),
  );
}
