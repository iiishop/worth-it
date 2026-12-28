import assert from "node:assert/strict";
export async function checkCash(page, total, trend = total) {
  for (const [label, expected] of [
    ["总支出", total],
    ["本期真实支出", trend],
  ]) {
    const amount = page
      .locator(".living")
      .getByText(label, { exact: true })
      .locator("..")
      .locator(".sr-only")
      .first();
    await amount.filter({ hasText: expected }).waitFor({ state: "attached" });
    assert.equal(await amount.textContent(), expected);
  }
}
