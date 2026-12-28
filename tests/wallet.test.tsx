// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Wallet } from "../src/components/wallet/Wallet";

const accounts = ["a", "b"].map((id, order) => ({
  id,
  order,
  type: "debit" as const,
  themeToken: "metal",
  last4: "0777",
  archived: false,
  name: "同名",
}));
const pots = accounts.map(({ id, order }) => ({
  id,
  order,
  name: id + "口袋",
  accountId: id,
  interestMode: "daily_compound",
  defaultApyBps: 200,
}));
const balances = pots.map(({ id }) => ({
  id,
  potId: id,
  currency: "JPY" as const,
  balanceCents: -1234,
  apyBpsOverride: 0,
}));
const sum = { known: 100, total: 100 };
const value = {
  ...sum,
  accounts: new Map(accounts.map(({ id }) => [id, sum])),
  pots: new Map(pots.map(({ id }) => [id, sum])),
};
const interest = {
  ...value,
  slots: new Map(
    balances.map(({ id }) => [id, { positive: false, converted: 0 }]),
  ),
};
const props = {
  accounts,
  pots,
  balances,
  value,
  interest,
  base: "CNY" as const,
};
function mount() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  function render(overrides: Partial<Parameters<typeof Wallet>[0]> = {}) {
    flushSync(() => root.render(<Wallet {...props} {...overrides} />));
  }
  render();
  const click = (selector: string, i = 0) =>
    flushSync(() =>
      node.querySelectorAll<HTMLButtonElement>(selector)[i].click(),
    );
  return { node, click, render, dispose: () => root.unmount() };
}
afterEach(() => document.body.replaceChildren());
it("keeps selection by ID, restores adjacent focus and never resurrects an archived selection", () => {
  const { node, click, render, dispose } = mount();
  click(".wi-face", 1);
  expect(node.textContent).toContain("b口袋");
  render({ accounts: accounts.map((a) => ({ ...a, order: 1 - a.order })) });
  expect(node.textContent).toContain("b口袋");
  render({ accounts: [accounts[0]] });
  expect(node.querySelector(".wi-pocket")).toBeNull();
  expect(document.activeElement).toBe(node.querySelector(".wi-face"));
  render();
  expect(node.querySelector(".wi-pocket")).toBeNull();
  dispose();
});
it("masks by default, respects explicit zero, yen precision and forced re-lock", () => {
  const { node, click, render, dispose } = mount();
  click(".wi-face");
  expect(node.textContent).not.toMatch(/0777|1,234|¥/);
  click('[aria-label="显示金额"]');
  expect(node.textContent).toContain("−JPY 1,234");
  expect(node.textContent).toContain("年化 0.00%");
  render({ locked: true });
  render();
  expect(node.textContent).not.toMatch(/0777|1,234|¥/);
  dispose();
});
