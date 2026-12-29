import { describe, expect, it, vi } from "vitest";
import { Wallet } from "lucide-react";
import { createGroups, editDraftKey, newDraftKey } from "./createEntries";

describe("create menu", () => {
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
