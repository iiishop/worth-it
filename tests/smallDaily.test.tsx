import { Ledger } from "../src/pages/Ledger";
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
      value={{
        baseCurrency: "CNY",
        currencySymbol: "€",
        categories: [],
        owners: [],
      }}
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

it.each([
  ["CNY", "¥20.00", "¥0.00"],
  ["JPY", "JPY 20", "JPY 0"],
  ["USD", "USD 20.00", "USD 0.00"],
  ["GBP", "GBP 20.00", "GBP 0.00"],
  ["EUR", "EUR 20.00", "EUR 0.00"],
  ["HKD", "HKD 20.00", "HKD 0.00"],
] as const)(
  "renders empty and populated %s ledgers in the configured unit",
  (baseCurrency, amount, zero) => {
    const today = "2024-03-01";
    const entry = {
      ...item,
      itemKind: "instant" as const,
      currency: baseCurrency,
      baseCurrency,
      purchaseDate: today,
      purchasePrice: baseCurrency === "JPY" ? 20 : 2000,
    };
    function amounts(items: (typeof entry)[]) {
      const html = renderToStaticMarkup(
        <Display.Provider
          value={{
            baseCurrency,
            currencySymbol: "¥",
            categories: [],
            owners: [],
          }}
        >
          <Ledger
            flows={[]}
            keyword=""
            filter={{
              owner: "",
              tag: "",
              sort: "new",
              category: "",
              status: "",
            }}
            clear={() => {}}
            clearScene={() => {}}
            openFlow={() => {}}
            items={items}
            today={today}
            open={() => {}}
          />
        </Display.Provider>,
      );
      return Array.from(
        html.matchAll(/<span class="sr-only">([^<]+)<\/span>/g),
        (m) => m[1],
      );
    }
    expect(amounts([])).toEqual([zero, zero, zero]);
    expect(amounts([entry])).toEqual([
      "−" + amount,
      zero,
      amount,
      "−" + amount,
      amount,
    ]);
  },
);
