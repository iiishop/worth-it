import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHoldingScreenshot as parseWithEvidence } from "../../src/services/holdingScreenshotParser";

// Keep exact equality on every original field, including absent ones.
// Verify the additive metadata independently of the legacy projection.
function parseHoldingScreenshot(
  input: Parameters<typeof parseWithEvidence>[0],
) {
  return parseWithEvidence(input).map(
    ({ sourceBoxes, marketValue, currency, reviewNotes, ...original }) => {
      expect(sourceBoxes?.length).toBeGreaterThan(0);
      if (marketValue) expect(Number(marketValue)).toBeGreaterThan(0);
      if (currency) expect(currency).toMatch(/^[A-Z]{3}$/);
      if (reviewNotes) expect(reviewNotes.length).toBeGreaterThan(0);
      return original;
    },
  );
}
function parse(...texts: string[]) {
  const lines = texts.map((text, i) => ({
    text,
    box: { x: 0.2, y: i * 0.05, width: 0.6, height: 0.03 },
  }));
  return parseHoldingScreenshot({ lines });
}
afterEach(() => vi.unstubAllGlobals());

it("keeps only typed position clues across wrapped labels and multiple markets, entirely offline", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const result = parse(
    "资金帐号：６００１２３",
    "股东姓名：合成甲",
    "手机号 13900000000",
    "证券代码：６００５１９ 证券名称：合成股份",
    "持仓数量 1,200 股",
    "成本价 ￥９．０００１",
    "现价 67.90 市值 81480.00",
    "港股 00700 名称 合成科技 持有 30股 成本均价 HK$ 330.100",
    "美股 AAPL 持仓 0.1250 股 当前价 34.88",
    "基金代码 110011 基金名称 合成混合(QDII)A",
    "持有份额：2,010.1009 份 单位成本 1.403600",
    "账号 600001 姓名 合成乙 持仓 800 股",
  );
  expect(result).toEqual([
    {
      market: "CN_A",
      symbol: "600519",
      name: "合成股份",
      shares: "1200",
      avgCost: "9.0001",
    },
    {
      market: "HK",
      symbol: "00700",
      name: "合成科技",
      shares: "30",
      avgCost: "330.100",
    },
    { market: "US", symbol: "AAPL", shares: "0.1250" },
    {
      market: "CN_FUND",
      symbol: "110011",
      name: "合成混合(QDII)A",
      shares: "2010.1009",
      avgCost: "1.403600",
    },
  ]);
  expect(network).not.toHaveBeenCalled();
});

it("uses explicit table columns and ignores market value, P/L and current price", () => {
  expect(
    parse(
      "证券代码 证券名称 持仓数量 现价 成本价 市值",
      "000001 合成实业 100 9.90 8.400 990.00",
      "00700 合成集团 2 430 -- 860",
      "AAPL 合成科技 0.3100 117.0 111.684 36.27",
      "600009 合成 30 40",
    ),
  ).toEqual([
    {
      market: "CN_A",
      symbol: "000001",
      name: "合成实业",
      shares: "100",
      avgCost: "8.400",
    },
    { market: "HK", symbol: "00700", name: "合成集团", shares: "2" },
    {
      market: "US",
      symbol: "AAPL",
      name: "合成科技",
      shares: "0.3100",
      avgCost: "111.684",
    },
    { market: "CN_A", symbol: "600009", name: "合成" },
  ]);
});

it("keeps partial candidates, never borrowing values across boundaries", () => {
  expect(
    parse(
      "基金代码 000001",
      "昨日收益 1.67",
      "持有市值 3000",
      "股票代码 000001",
      "持仓 20",
      "资金账号 123456",
      "成本价 60",
      "BRK.B 持仓 2.450 每股成本 $550.0200",
      "110011 持有份额 17.40 份 净值 3.010",
    ),
  ).toEqual([
    { market: "CN_FUND", symbol: "000001" },
    { market: "CN_A", symbol: "000001", shares: "20" },
    { market: "US", symbol: "BRK.B", shares: "2.450", avgCost: "550.0200" },
    { market: "CN_FUND", symbol: "110011", shares: "17.40" },
  ]);
});

it("drops account rows, unlabeled contacts, and split or masked identifiers", () => {
  expect(
    parse(
      "账户名称 合成甲",
      "资金 账 号 600519 持仓 1",
      "客户号 00700 持仓 90",
      "用户名 AAPL 持有 90",
      "姓名",
      "合成乙",
      "账号",
      "600000",
      "账户余额 200",
      "证券代码 600111 名称 合成丙 手机号 139 0000 0000",
      "资金帐号 123****456 持仓 100",
      "股东代码 600222",
      "会员ID 000001",
      "证券代码 600888",
      "合成丁",
      "持股数 25",
      "成本价 9.99",
      "持有人 合成戊",
      "基金代码 110011 名称 合成己@demo.test",
      "代码 600333 证券名称 6222222222222222222",
      "Account AAPL 持仓 33",
      "证券代码 600777 姓 名 合成庚",
    ),
  ).toEqual([{ market: "CN_A", symbol: "600888" }]);
});

it.each(["0", "1,2", "-23", "1.2.3", "5%", "100万元", "1e9", "0.000"])(
  "does not salvage a prefix from %s",
  (value) => {
    expect(parse("港股 00700 持仓 " + value + " 成本价 " + value)).toEqual([
      { market: "HK", symbol: "00700" },
    ]);
  },
);
it("does not guess ambiguous instruments, copy arbitrary free text, or invent zero cost", () => {
  expect(
    parse(
      "代码 123456",
      "HKD 300.50",
      "USD 持仓 5",
      "600001",
      "证券代码 ABCDEFG",
      "基金代码 110011",
      "名称 合成*甲",
      "持有金额 2345",
      "总成本 2000",
      "最新净值 4.1234",
      "A股 00700 持仓 1",
      "港股 AAPL 持仓 10",
    ),
  ).toEqual([{ market: "CN_FUND", symbol: "110011" }]);
});

it("drops mismatched fund codes, private fields in a table, and account names on adjacent lines", () => {
  expect(
    parse(
      "基金代码 00700",
      "股票代码 600222 名称 合成制造",
      "姓名：合成甲",
      "证券代码 600333",
      "名称 合成乙",
      "持仓 10",
      "证券代码 证券名称 持仓数量 成本价",
      "000001 13900000000 100 2",
      "000003 客户姓名 123 40",
      "Account Name: Test",
      "持仓 80",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600222", name: "合成制造" },
    { market: "CN_A", symbol: "600333", shares: "10" },
  ]);
});

it("never moves an orphan price or quantity past an unknown instrument", () => {
  expect(
    parse(
      "证券代码 600519",
      "证券代码 ??",
      "成本价 100",
      "持有 50",
      "港股 00700",
      "基金代码 000001 基金名称 合成成长",
      "单位净值 10",
      "成本价 0.9123",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600519" },
    { market: "HK", symbol: "00700" },
    {
      market: "CN_FUND",
      symbol: "000001",
      name: "合成成长",
      avgCost: "0.9123",
    },
  ]);
});

it("uses the fund header even when the ticker also exists in Shenzhen", () => {
  expect(
    parse(
      "基金代码 基金名称 持有份额 单位成本 累计收益",
      "000001 合成精选A 821.009 0.8246 50.00",
      "AAPL 合成 30 20 40",
    ),
  ).toEqual([
    {
      market: "CN_FUND",
      symbol: "000001",
      name: "合成精选A",
      shares: "821.009",
      avgCost: "0.8246",
    },
  ]);
});
it("keeps wrapped private values out until a new instrument or table starts", () => {
  expect(
    parse("资金账号", "600123 持仓 20", "证券代码 600519", "持仓 10"),
  ).toEqual([{ market: "CN_A", symbol: "600519", shares: "10" }]);
  expect(
    parse(
      "姓名：",
      "ABC 持仓 3",
      "00700 成本价 2",
      "美股 AAPL 持仓 1",
      "资金 账 号：",
      "600123 持有 5",
      "基金代码 基金名称 持有份额",
      "000001 合成 2",
    ),
  ).toEqual([
    { market: "US", symbol: "AAPL", shares: "1" },
    { market: "CN_FUND", symbol: "000001", name: "合成", shares: "2" },
  ]);
});
it("does not treat a standalone code label as a security field inside a private section", () => {
  expect(parse("客户", "代码 600123 持仓 2", "股票代码 000001 持仓 3")).toEqual(
    [{ market: "CN_A", symbol: "000001", shares: "3" }],
  );
});

it.each([
  "资金账号：",
  "客户号 123456 资金账号：",
  "客户号 1234 资金账号：",
  "资金账号 2 客户号：",
  "客户号： 资金账号 123456",
  "客户号１２３４５６７８资金账号：",
  "客户号 12 姓名：",
  "资金账号： 持仓 200",
  "客户号 123456 资金 账 号：",
  "客户号 12 姓 名：",
  "客户号 123456\n资金账号：",
  "资金账号 23 客户号：",
])("isolates each private field in %s", (label) => {
  expect(
    parse(
      "证券代码 000001",
      label,
      "600123 持仓 20",
      "名称 合成甲 成本价 12",
      "证券代码 证券名称",
      "00700 持仓 20",
      "证券代码 600519",
      "持仓 10",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "000001" },
    { market: "CN_A", symbol: "600519", shares: "10" },
  ]);
});
it.each([
  "客户号 1 资金账号 23",
  "资金账号：123456 客户号：1234",
  "姓名 合成甲",
  "资金账号 23",
])("keeps holdings after complete fields %s", (label) => {
  expect(parse(label, "600519 持仓 10")).toEqual([
    { market: "CN_A", symbol: "600519", shares: "10" },
  ]);
});
it("groups boxes by visual row before separating fields and table columns", () => {
  const lines = [
    ["客户号", "123456", "资金账号："],
    ["600123", "持仓", "20"],
    ["证券代码", "证券名称", "持仓数量"],
    ["00700", "合成科技", "30"],
  ]
    .flatMap((row, i) =>
      row.map((text, j) => ({
        text,
        box: { x: j * 0.25, y: i * 0.1, width: 0.2, height: 0.05 },
      })),
    )
    .reverse();
  expect(parseHoldingScreenshot({ lines })).toEqual([
    { market: "HK", symbol: "00700", name: "合成科技", shares: "30" },
  ]);
});
it("restores a valid table after a private continuation", () => {
  expect(
    parse(
      "资金账号：",
      "600123 持仓 20",
      "证券代码 证券名称 持仓数量",
      "00700 合成科技 30",
    ),
  ).toEqual([
    { market: "HK", symbol: "00700", name: "合成科技", shares: "30" },
  ]);
});
it("accepts cost-only columns after delimited identity fields", () => {
  expect(
    parse(
      "客户号 12 | | 资金账号：",
      "600123 持仓 20",
      "证券代码 证券名称 成本价",
      "00700 合成科技 30",
    ),
  ).toEqual([
    { market: "HK", symbol: "00700", name: "合成科技", avgCost: "30" },
  ]);
});

it.each([
  "证券代码证券名称持仓数量成本价最新价",
  "证券代码证券名称 持仓数量 咸本价 最新价",
  "证券代码 证券名称持仓数量 成本价最新价",
])("recovers joined Android headers without shifting prices: %s", (header) => {
  const lines = [
    [header],
    ["600002", "合咸甲", "100", "10.00 11.00"],
    ["600003", "合成乙", "200", "9.00", "8.00"],
    ["600004", "合成丙", "300", "8.00"],
    ["600005", "合成丁", "400", "--", "7.00"],
    ["600006", "客户号", "500", "4.00", "3.00"],
  ]
    .flatMap((row, i) =>
      row.map((text, j) => ({
        text,
        box: {
          x: j * 0.19,
          y: i * 0.14 + j * 0.002,
          width: 0.16,
          height: 0.05,
        },
      })),
    )
    .reverse();
  expect(parseHoldingScreenshot({ lines })).toEqual([
    {
      market: "CN_A",
      symbol: "600002",
      name: "合咸甲",
      shares: "100",
      avgCost: "10.00",
    },
    {
      market: "CN_A",
      symbol: "600003",
      name: "合成乙",
      shares: "200",
      avgCost: "9.00",
    },
    { market: "CN_A", symbol: "600004", name: "合成丙" },
    { market: "CN_A", symbol: "600005", name: "合成丁", shares: "400" },
  ]);
});

it("reads joined quantity labels only outside private sections", () => {
  expect(
    parse(
      "我的持仓",
      "600002合成甲持有100股",
      "600003 合成乙持有200股",
      "资金账号：",
      "600004合成丙持有300股",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600002" },
    { market: "CN_A", symbol: "600003" },
  ]);
});

it("requires a clear quantity boundary and unit for unlabeled rows", () => {
  expect(
    parse(
      "600002 100",
      "600000100股",
      "600518 州茅台100股",
      "600519 州茅台持有100股",
      "TSLA 100 shares",
      "MSFT 25 120.00 135.00",
      "电话 600003 200股",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600519" },
    { market: "US", symbol: "TSLA", shares: "100" },
  ]);
});

it.each([
  "已卖出",
  "已清仓",
  "成交量",
  "可用数量",
  "可卖",
  "买入",
  "昨日持有",
  "已不再持有",
])("never presents %s as a current holding", (label) => {
  const mixed = (first: string, last: string) =>
    parse(
      "我的持仓",
      first,
      "600022合成乙" + label + "100股",
      "600023 合成丙 " + label + " 300 股",
      last,
    );
  const review = mixed("600021合成甲持有200股", "600024 合成丁 持有 400 股");
  expect(review).toContainEqual({ market: "CN_A", symbol: "600021" });
  expect(review).toContainEqual({ market: "CN_A", symbol: "600024" });
  for (const row of review)
    expect(row).toEqual({ market: "CN_A", symbol: row.symbol });
  expect(
    mixed("600021合成甲当前持有200股", "600024 合成丁 目前持有 400 股"),
  ).toEqual([
    { market: "CN_A", symbol: "600021", shares: "200" },
    { market: "CN_A", symbol: "600024", shares: "400" },
  ]);
});
it("retains codes but never carries ambiguous quantities or costs into review", () => {
  expect(parse("证券代码 600888", "上月", "持股数 25", "成本价 9.99")).toEqual([
    { market: "CN_A", symbol: "600888" },
  ]);
  expect(
    parse(
      "600021合成甲持有200股",
      "600022合成乙已卖出100股",
      "600023合成丙已清仓300股",
      "600024合成丁持有400股",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600021" },
    { market: "CN_A", symbol: "600024" },
  ]);
});
it("accepts explicit name boundaries and direct quantity labels", () => {
  expect(
    parse(
      "证券代码 600888 证券名称 合成丁",
      "持股数 25",
      "成本价 9.99",
      "600002持有100股",
      "600003 证券名称 合成乙 持有200股",
      "600519 州茅台目前持有100股",
    ),
  ).toEqual([
    {
      market: "CN_A",
      symbol: "600888",
      name: "合成丁",
      shares: "25",
      avgCost: "9.99",
    },
    { market: "CN_A", symbol: "600002", shares: "100" },
    { market: "CN_A", symbol: "600003", name: "合成乙", shares: "200" },
    { market: "CN_A", symbol: "600519", shares: "100" },
  ]);
});
it("does not treat an English transaction as a position", () => {
  expect(parse("TSLA sold 100 shares", "MSFT available 40 shares")).toEqual([]);
});
it.each(["可用数量市值", "未识别字段市值", "可卖股数市值", "成本均价市值"])(
  "cannot compensate for an omitted cost by collapsing %s",
  (labels) => {
    expect(
      parse(
        "证券代码证券名称 持仓数量 " + labels + " 成本价 最新价",
        "600025 合成甲 100 80 1100 11.00",
      ),
    ).toEqual(
      labels === "可用数量市值" || labels === "可卖股数市值"
        ? [{ market: "CN_A", symbol: "600025", name: "合成甲" }]
        : [],
    );
  },
);
it("distinguishes available shares, market value and unit cost in a complete table", () => {
  expect(
    parse(
      "证券代码证券名称 持仓数量 可用数量市值 成本价 最新价",
      "600025 合成甲 100 80 1100 -- 11.00",
      "600026 合成乙 200 90 2200 9.00 11.00",
      "600027 合成 丙 200 90 2200 11.00",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600025", name: "合成甲", shares: "100" },
    {
      market: "CN_A",
      symbol: "600026",
      name: "合成乙",
      shares: "200",
      avgCost: "9.00",
    },
  ]);
});

describe("current quantity ownership", () => {
  const period = [
    "600021 岑屿 当前持有 200 股",
    "600022 槐序云帆 上月持有 100 股",
    "600023 合成丙 计划持有 300 股",
    "600024 合成丁 当前持有 400 股",
  ];
  const positions = (rows: string[][]) =>
    parseHoldingScreenshot({
      lines: rows.flatMap((r, i) =>
        r
          .map((text, j) => ({
            text,
            box: {
              x: j / r.length,
              y: i * 0.1,
              width: 0.91 / r.length,
              height: 0.05,
            },
          }))
          .reverse(),
      ),
    })
      .filter((r) => r.shares)
      .map((r) => [r.symbol, r.shares]);
  it.each(["spaced", "joined", "boxes"])(
    "binds current labels in %s",
    (mode) => {
      expect(
        positions(
          period.map((r) =>
            mode === "boxes"
              ? r.split(" ")
              : [mode === "joined" ? r.replaceAll(" ", "") : r],
          ),
        ),
      ).toEqual([
        ["600021", "200"],
        ["600024", "400"],
      ]);
    },
  );
  it.each(["岑屿", "槐序云帆"])(
    "ignores independent available fields for %s",
    (name) => {
      for (const fields of [
        ["目前持有 37 股", "可用 13 股"],
        ["可用 13 股", "目前持有 37 股"],
      ]) {
        expect(positions([["600031 " + name, ...fields]])).toEqual([
          ["600031", "37"],
        ]);
      }
    },
  );
  it.each([
    "上月 持有 37 股 成本价 9",
    "预计持有 37 股",
    "持仓 37 股 持仓 13 股",
    "持仓 37 元",
    "持仓 37元",
    "持仓 37 份",
    "持有 ¥37",
    "持有 37 万元",
  ])("does not infer shares from %s", (field) => {
    expect(positions([["证券代码 600031", field]])).toEqual([]);
  });
  it("retains qualifiers on adjacent lines and clears them at the next code", () => {
    expect(
      positions([
        ["证券代码 600031"],
        ["上月"],
        ["持有 37 股"],
        ["600032 槐序云帆 计划持有 13 股"],
        ["成本价 11"],
        ["证券代码 600033"],
        ["持有 7 股"],
      ]),
    ).toEqual([["600033", "7"]]);
  });
  it("rejects contradictory evidence even across rows", () => {
    expect(
      positions([
        ["证券代码 600031", "持有 37 股"],
        ["持仓 13 股"],
        ["600031 当前持有 37 股"],
      ]),
    ).toEqual([]);
    expect(
      positions([["600031 当前持有 37 股"], ["600031 当前持有 13 股"]]),
    ).toEqual([]);
  });
  it("isolates headers and private fields", () => {
    expect(
      positions([
        ["资金账号："],
        ["600031 岑屿 当前持有 37 股"],
        ["证券代码证券名称可用数量持仓数量成本价"],
        ["600032 合成甲 13 37 9.00"],
        ["600033 合成乙 14 99元 2.00"],
      ]),
    ).toEqual([["600032", "37"]]);
  });
});

it("binds a cost to its own scope even when there is no quantity after the qualifier", () => {
  expect(
    parse(
      "证券代码 600888",
      "上月",
      "成本价 9.99",
      "证券代码 600889",
      "持有 25 股",
      "上月",
      "成本价 9.99",
      "证券代码 600890",
      "持有 25 股",
      "成本价 9.99",
    ),
  ).toEqual([
    { market: "CN_A", symbol: "600888" },
    { market: "CN_A", symbol: "600889", shares: "25" },
    { market: "CN_A", symbol: "600890", shares: "25", avgCost: "9.99" },
  ]);
});

describe("section ownership before conflict detection", () => {
  const header = "证券代码 证券名称 持仓数量 成本价 最新价";
  const current = [
    "当前持仓",
    "证券代码 600035",
    "持仓数量 200 股",
    "成本价 10.00",
  ];
  const previous = [
    "上月持仓",
    "证券代码 600036",
    "持仓数量 135 股",
    "成本价 9.00",
  ];
  const same = previous.map((s) => s.replace("600036", "600035"));
  const table = ["当前持仓", header, "600035 合成甲 200 10.00 11.00"];
  const plan = ["计划持仓", header, "600037 合成丙 300 12.00 13.00"];
  it.each([
    ["current", current],
    ["list", [...previous, ...current]],
    [
      "table",
      [...table, "上月持仓", header, "600036 合成乙 135 9.00 8.00", ...plan],
    ],
    ["same code before", [...same, ...current]],
    ["same code after", [...current, ...same]],
    ["table to fields", [...plan, ...current]],
    ["fields to table", [...previous, ...table]],
    [
      "repeated header",
      [...plan, header, "600035 合成甲 135 9.00 8.00", ...current],
    ],
    ["another security", [...previous, ...same.slice(1), ...current]],
    ["unknown period", ["对比期持仓明细", ...same.slice(1), ...current]],
    ["suffix period", ["持仓（上月）", ...same.slice(1), ...current]],
    ["split title", ["上 月\t持 仓", ...same.slice(1), ...current]],
    ["neutral title", [...previous, "我的持仓", ...same.slice(1), ...current]],
  ] as const)("keeps current evidence only in %s", (_, rows) => {
    expect(parse(...rows)).toEqual([
      expect.objectContaining({
        symbol: "600035",
        shares: "200",
        avgCost: "10.00",
      }),
    ]);
  });
  it("still rejects conflicts between current sections", () => {
    const rows = parse(
      ...current,
      ...previous,
      ...table.map((s) => s.replace("200", "135")),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.shares).toBeUndefined();
      expect(row.avgCost).toBeUndefined();
    }
  });
});

it("uses prominent section titles before identities even if OCR damages the holding noun", () => {
  const rows = [
    ["上月特仓", 54],
    ["证券代码 600036", 36],
    ["持仓数量135股", 40],
    ["成本价9.00", 36],
    ["当前诗仓", 56],
    ["证券代码 600035", 38],
    ["持仓数量 200股", 36],
    ["成本价 10.00", 38],
    ["对比区", 58],
    ["证券代码证券名称持仓数量成本价", 38],
    ["600035 合成甲 135 9.00", 38],
  ] as const;
  expect(
    parseHoldingScreenshot({
      lines: rows
        .map(([text, height], i) => ({
          text,
          box: { x: 0.03, y: i * 0.1, width: 0.7, height: height / 1400 },
        }))
        .reverse(),
    }),
  ).toEqual([
    { market: "CN_A", symbol: "600035", shares: "200", avgCost: "10.00" },
  ]);
});
