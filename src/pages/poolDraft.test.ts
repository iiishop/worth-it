import { expect, it } from "vitest";
import type { BurnPool } from "../domain/burnPool";
import { clearPoolDrafts, draftKey, startPoolDraft } from "./poolDraft";

it("clears all revisions of one pool without touching creation or another pool", () => {
  const pool: BurnPool = {
    id: 'pool,"1"',
    name: "通勤",
    categoryId: "other",
    ownerId: "self",
    status: "active",
    currency: "CNY",
    baseCurrency: "CNY",
    startDate: "2026-04-08",
    topUps: [],
    checkpoints: [],
  };
  const keep = [
    draftKey({ action: "create", pool }),
    draftKey({ action: "edit", pool: { ...pool, id: "other", name: pool.id } }),
  ];
  const keys = [
    ...keep,
    draftKey({ action: "edit", pool }),
    draftKey({ action: "edit", pool: { ...pool, name: "旧名" } }),
    draftKey({ action: "top", pool }),
    draftKey({ action: "check", pool }),
  ];
  const drafts = new Map(
    keys.map((key) => [key, startPoolDraft(pool, pool.startDate)]),
  );
  clearPoolDrafts(drafts, pool.id);
  expect([...drafts.keys()]).toEqual(keep);
});
