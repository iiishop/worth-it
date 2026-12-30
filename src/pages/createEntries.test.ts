import { describe, expect, it, vi } from "vitest";
import { Wallet } from "lucide-react";
import type { BurnPool } from "../domain/burnPool";
import { createGroups, editDraftKey, newDraftKey } from "./createEntries";
import { draftKey, newPoolDraftKey } from "./poolDraft";

describe("create menu", () => {
  it("only resumes a new pool in its original base currency", () => {
    const pool: BurnPool = {
      id: "p",
      name: "合成",
      categoryId: "other",
      ownerId: "self",
      status: "active",
      currency: "USD",
      baseCurrency: "CNY",
      startDate: "2026-04-08",
      topUps: [],
      checkpoints: [],
    };
    const drafts = new Set([draftKey({ action: "create", pool })]);
    expect(newPoolDraftKey("CNY")).toBe('["create","CNY",null,null]');
    for (const action of ["edit", "top", "check"] as const)
      expect(drafts.has(draftKey({ action, pool }))).toBe(false);
    expect(drafts.has(newPoolDraftKey("CNY"))).toBe(true);
    expect(drafts.has(newPoolDraftKey("USD"))).toBe(false);
  });
  it("routes each initial kind to its own draft and every template to its seed", () => {
    const entries = createGroups().flatMap((g) => g.entries);
    expect(
      entries.filter((e) => e.type === "item").map((e) => newDraftKey(e.kind)),
    ).toEqual(["new:durable", "new:consumable", "new:instant"]);
    expect(entries.filter((e) => e.type === "plan").map((e) => e.seed)).toEqual(
      ["房租", "会员", ""],
    );
    expect(
      entries.filter((e) => e.type === "position").map((e) => e.mode),
    ).toEqual(["手动填写", "持仓截图识别"]);
  });
  it("keeps imported IDs distinct from all create entries and other edits", () => {
    const keys = createGroups()
      .flatMap((g) => g.entries)
      .filter((e) => e.type === "item")
      .map((e) => newDraftKey(e.kind));
    const edits = keys.map(editDraftKey);
    const all = [...keys, ...edits, ...edits.map(editDraftKey)];
    expect(new Set(all).size).toBe(all.length);
  });
  it("only offers an account action when supplied", () => {
    const open = vi.fn();
    const groups = createGroups({ label: "钱包", icon: Wallet, open });
    const action = groups.at(-1)!.entries.at(-1)!;
    if (action.type !== "extension") throw Error();
    action.open();
    expect(open).toHaveBeenCalledOnce();
    expect(
      createGroups()
        .flatMap((g) => g.entries)
        .some((e) => e.type === "extension"),
    ).toBe(false);
  });
});
