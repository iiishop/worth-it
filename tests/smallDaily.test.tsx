import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Display, ItemDaily } from "../src/components/Parts";
import { cost } from "../src/domain/cost";
import { item } from "./item";
vi.mock(import("../src/theme/motion"), async (load) => ({
  ...(await load()),
  useQuiet: () => true,
}));
it.each([
  [6, 10, "&lt; €0.01"],
  [4, 10, "&lt; €0.01"],
  [0, 10, "€0.00"],
  [2, 0, "€0.00"],
  [10, 10, "€0.01"],
  [15, 10, "€0.02"],
] as const)("formats net %i over %i days", (net, days, text) => {
  const c = cost(
    {
      ...item,
      purchasePrice: net,
      purchaseDate: days ? "2024-02-20" : "2025-01-01",
    },
    "2024-03-01",
  );
  const html = renderToStaticMarkup(
    <Display.Provider
      value={{ currencySymbol: "€", categories: [], owners: [] }}
    >
      <ItemDaily {...c} />
    </Display.Provider>,
  );
  expect(html).toContain('<span class="sr-only">' + text + "</span>");
});
it("uses one yen as the minimum display unit for yen daily costs", () => {
  expect(
    renderToStaticMarkup(
      <ItemDaily currency="JPY" net={3} days={4} daily={1} />,
    ),
  ).toContain("&lt; JPY 1");
});
