import { it, expect } from "vitest";
import { parseOrderScreenshot } from "../../src/services/orderScreenshotParser";
function line(
  text: string,
  x: number,
  y: number,
  width = 0.18,
  height = 0.026,
) {
  return { text, box: { x, y, width, height } };
}
function scan(...lines: ReturnType<typeof line>[]) {
  return parseOrderScreenshot({ lines, imageWidth: 1080, imageHeight: 1850 });
}
// Synthetic bills transcribed by hand. Approximate normalized geometry,
// independent of native image decoding and recognition.
function bill(b: boolean) {
  return [
    line("支付成功", 0.41, 0.065),
    line(b ? "春日咖啡店" : "青菜面馆", 0.11, 0.21, 0.25),
    line(b ? "订单金额" : "商品金额", 0.11, 0.28),
    line(b ? "¥36.00" : "¥28.00", 0.76, 0.277),
    line(b ? "红包抵扣" : "商家优惠", 0.11, 0.34),
    line(b ? "-¥8.00" : "-¥5.00", 0.77, 0.338),
    line(b ? "实付" : "实付金额", 0.11, 0.4),
    line(b ? "¥28.00" : "¥23.00", 0.76, 0.397),
    line("付款时间", 0.11, 0.49),
    line("2026-12-27 12:05", 0.32, 0.49, 0.4),
  ];
}
it("replays identical A rows around B", () => {
  const a = bill(false),
    first = scan(...a),
    second = scan(...bill(true)),
    last = scan(...a);
  expect(last).toEqual(first);
  expect(first).toMatchObject({
    name: "青菜面馆",
    quickPreset: "lunch",
    purchasePriceCents: 2300,
  });
  expect(second).toMatchObject({
    name: "春日咖啡店",
    quickPreset: "coffee",
    purchasePriceCents: 2800,
  });
});
it.each(["雾棱采样匣", "Sólrún Æther", "Жарптица"])(
  "anchors %s without using a category",
  (title) => {
    expect(
      scan(
        line("京东", 0.06, 0.08),
        line("收货地址", 0.05, 0.13),
        line("虚构市测试路", 0.1, 0.17),
        line("探寻星环", 0.31, 0.22),
        line(title, 0.31, 0.3, 0.32),
        line("¥42", 0.76, 0.297),
        line("×1", 0.8, 0.34),
        line("唤醒星砂", 0.61, 0.375),
        line("实付 ¥42", 0.65, 0.48),
        line("投递回声", 0.3, 0.92),
      ),
    ).toMatchObject({ name: title, skuSpec: null, purchasePriceCents: 4200 });
  },
);
it("keeps unfamiliar names in their columns across wrapped values", () => {
  expect(
    scan(
      ...[
        line("美团外卖", 0.1, 0.08),
        line("商户名称", 0.06, 0.18),
        line("退款星", 0.51, 0.17),
        line("雾窟", 0.51, 0.205),
        line("退货退款星砂", 0.06, 0.29, 0.32),
        line("×1", 0.62, 0.283),
        line("实付", 0.06, 0.44),
        line("¥27", 0.73, 0.43),
        line("退款须知", 0.5, 0.9),
      ].reverse(),
    ),
  ).toMatchObject({
    name: "退款星雾窟",
    storeName: "退款星雾窟",
    purchasePriceCents: 2700,
  });
});
it("keeps a masked wrapped veto adjacent to help", () => {
  const result = scan(
    line("微信支付", 0.1, 0.08),
    line("商户名称", 0.08, 0.15),
    line("退货琉光", 0.5, 0.15),
    line("实付", 0.08, 0.22),
    line("¥52", 0.6, 0.22),
    line("交易状态", 0.08, 0.32),
    line("交易成功", 0.55, 0.31),
    line("部分", 0.55, 0.35),
    line("退款 银行卡尾号1234", 0.55, 0.39),
    line("申请退款", 0.54, 0.425),
  );
  expect(result).toMatchObject({
    storeName: "退货琉光",
    purchasePriceCents: null,
    reviewReason: "payment",
  });
  expect(JSON.stringify(result)).not.toContain("1234");
});

it("does not promote unknown actions below a total or in the footer", () => {
  expect(
    scan(
      line("京东", 0.05, 0.08),
      line("实付 ¥42", 0.64, 0.39),
      line("飞向云端", 0.31, 0.46),
      line("唤醒晨星", 0.3, 0.92),
    ),
  ).toMatchObject({ name: null, purchasePriceCents: 4200 });
});
it("keeps the transaction separate from the footer", () => {
  expect(
    scan(
      ...bill(false),
      line("退款金额说明", 0.2, 0.88),
      line("申请退款", 0.2, 0.92),
    ),
  ).toMatchObject({ purchasePriceCents: 2300 });
});
it("isolates item text even when it contains a state phrase", () => {
  expect(
    scan(
      line("美团外卖", 0.06, 0.08),
      line("商户名称：退款星轨", 0.06, 0.14),
      line("已退款星云", 0.06, 0.24),
      line("×1", 0.8, 0.24),
      line("实付 ¥36", 0.06, 0.45),
    ),
  ).toMatchObject({ name: "退款星轨", purchasePriceCents: 3600 });
});
it("does not let a masked row turn a failed wallet into a merchandise card", () => {
  expect(
    scan(
      line("微信支付", 0.05, 0.08),
      line("银行卡尾号 4321", 0.05, 0.12),
      line("当前状态 已退款", 0.05, 0.17),
      line("商户名称 退货星环", 0.05, 0.24),
      line("实付 ¥66", 0.05, 0.4),
    ),
  ).toMatchObject({
    reviewReason: "payment",
    purchasePriceCents: null,
    storeName: "退货星环",
  });
});
it("supports text without usable coordinates", () => {
  const result = scan(
    ...[
      "支付宝",
      "商户名称：星辉工坊",
      "交易状态：已部分退款",
      "实付：¥9",
      "付款时间：2026-01-01",
    ].map((text) => line(text, 0, 0, 0, 0)),
  );
  expect(result).toMatchObject({
    storeName: "星辉工坊",
    purchasePriceCents: null,
    reviewReason: "payment",
    purchaseDate: "2026-01-01",
  });
});
it("does not swallow a real refund next to an action in the right column", () => {
  expect(
    scan(
      ...bill(true),
      line("退款金额", 0.11, 0.72),
      line("¥5", 0.76, 0.72),
      line("退款说明", 0.76, 0.76),
    ),
  ).toMatchObject({ purchasePriceCents: null, reviewReason: "payment" });
});
it("does not promote an unknown payment method to a channel", () => {
  expect(
    scan(
      line("账单详情", 0.1, 0.12),
      line("支付方式：星际积分", 0.1, 0.32),
      line("实付 ¥9", 0.1, 0.43),
    ),
  ).toMatchObject({ channel: null, purchasePriceCents: 900 });
});
it.each(["退款去向：银行卡 ****1234", "实际退款 ¥2", "交易状态：已部分退款"])(
  "keeps masked or monetary evidence %s around the total",
  (fact) => {
    for (const values of [
      [fact, "实付 ¥36"],
      ["实付 ¥36", fact],
    ]) {
      const r = scan(
        ...["账单详情", "商户名称：云际退货塔", ...values, "退款金额说明"].map(
          (text, i) => line(text, 0.08, 0.14 + i * 0.09),
        ),
      );
      expect(r).toMatchObject({
        storeName: "云际退货塔",
        purchasePriceCents: null,
        reviewReason: "payment",
      });
      expect(JSON.stringify(r)).not.toContain("1234");
    }
  },
);
it("keeps a cropped rejection with a private reference out of product inference", () => {
  const result = scan(
    line("银行卡尾号 4321", 0.05, 0.08),
    line("商户名称 退货星环", 0.05, 0.17),
    line("实付 ¥66", 0.05, 0.25),
    line("当前状态 已退款", 0.05, 0.4),
  );
  expect(result).toMatchObject({
    reviewReason: "payment",
    purchasePriceCents: null,
    storeName: "退货星环",
  });
});
it("uses canonical tag aliases and negative context", () => {
  expect(
    scan(
      line("京东", 0.1, 0.08),
      line("Æther wireless keyboard", 0.31, 0.24),
      line("实付 ¥36", 0.1, 0.45),
    ).suggestedCategoryId,
  ).toBe("peripheral");
  expect(
    scan(
      line("京东", 0.1, 0.08),
      line("星海 不含充电器", 0.31, 0.24),
      line("实付 ¥36", 0.1, 0.45),
    ).suggestedCategoryId,
  ).toBe("other");
});
it("keeps the final debit independent of an unfinished detail", () => {
  expect(
    scan(
      line("支付宝", 0.1, 0.1),
      line("-¥16", 0.4, 0.22),
      line("优惠", 0.1, 0.42),
    ),
  ).toMatchObject({ purchasePriceCents: 1600 });
});
it("keeps a takeout item with its own price and count inside a rejected bill", () => {
  expect(
    scan(
      line("美团外卖", 0.08, 0.09),
      line("店铺：水星工坊", 0.08, 0.17),
      line("星云琥珀", 0.3, 0.25),
      line("¥25", 0.75, 0.25),
      line("×1", 0.76, 0.29),
      line("实付 ¥25", 0.12, 0.5),
      line("退款金额 ¥5", 0.1, 0.55),
    ),
  ).toMatchObject({
    itemKind: "instant",
    name: "水星工坊",
    reviewReason: "payment",
    purchasePriceCents: null,
  });
});
it("does not expose masked continuations through a joined merchant value", () => {
  const r = scan(
    line("支付宝", 0.08, 0.09),
    line("商户名称", 0.08, 0.24),
    line("月球工坊", 0.45, 0.24),
    line("尾号 1234", 0.45, 0.28),
    line("实付 ¥9", 0.1, 0.45),
  );
  expect(r).toMatchObject({
    name: null,
    storeName: null,
    purchasePriceCents: 900,
  });
});
it.each(["支付失败", "待付款", "交易已关闭", "未结算"])(
  "does not consume %s as the value of a missing dish",
  (status) => {
    const r = scan(
      ...["饿了么", "菜品", status, "实付 ¥25"].map((text, i) =>
        line(text, 0.1, 0.08 + i * 0.06),
      ),
    );
    expect(r).toMatchObject({
      name: null,
      reviewReason: "payment",
      purchasePriceCents: null,
    });
  },
);
it("does not treat a spaced address label as a closed field", () => {
  expect(
    scan(
      line("收 货 地 址", 0.1, 0.1),
      line("云间驿站", 0.31, 0.2),
      line("实付 ¥9", 0.1, 0.35),
    ),
  ).toMatchObject({ name: null, thumbnailCropBox: null });
});
it("does not treat an aligned amount in a footer as a debit", () => {
  expect(scan(...bill(true), line("-¥3", 0.74, 0.9))).toMatchObject({
    purchasePriceCents: 2800,
  });
});

const wallet = [
  line("微信支付", 0.1, 0.08),
  line("付款时间：2026-12-21 12:05", 0.1, 0.24),
];
const heading = [line("商户名称", 0.08, 0.32), line("星空工坊", 0.53, 0.32)];
const review = {
  storeName: "星空工坊",
  purchaseDate: "2026-12-21",
  purchasePriceCents: null,
  reviewReason: "payment",
};
it.each([
  "已退款",
  "退款金额 ¥5",
  "退款去向 银行卡尾号1234",
  "未结算",
  "支付失败",
  "已部分退款",
  "交易已撤销",
])("separates the right-column fact %s from a merchant", (fact) => {
  for (const y of [0.18, 0.65]) {
    const r = scan(
      ...[
        ...wallet,
        line("实付 ¥36", 0.1, y),
        ...heading,
        line(fact, 0.53, 0.36),
        ...(y > 0.36 ? [line("退款帮助", 0.53, 0.4)] : []),
      ].reverse(),
    );
    expect(r).toMatchObject(review);
    expect(JSON.stringify(r)).not.toContain("1234");
  }
});
it.each(["支付失败", "未结算", "已退款"])(
  "preserves %s above help",
  (state) => {
    expect(
      scan(
        ...wallet,
        line("实付 ¥36", 0.1, 0.18),
        ...heading,
        line("交易状态", 0.08, 0.44),
        line(state, 0.55, 0.44),
        line("退款帮助", 0.55, 0.48),
      ),
    ).toMatchObject(review);
  },
);
it.each(["部分退款规则", "如何申请部分退款", "退款金额说明", "退款帮助"])(
  "isolates guidance %s at the card edge and footer",
  (help) => {
    for (const [x, y] of [
      [0.53, 0.36],
      [0.4, 0.91],
    ]) {
      expect(
        scan(
          ...wallet,
          line("实付 ¥36", 0.1, 0.18),
          ...heading,
          line(help, x, y),
        ),
      ).toMatchObject({
        purchasePriceCents: 3600,
        storeName: "星空工坊",
        reviewReason: null,
      });
    }
  },
);
it("keeps a three-line merchant and a counted item with refund language", () => {
  expect(
    scan(
      line("美团外卖", 0.1, 0.08),
      ...heading,
      line("星云", 0.53, 0.36),
      line("北岸", 0.53, 0.4),
      line("退货退款流岚", 0.1, 0.46),
      line("×1", 0.76, 0.46),
      line("实付 ¥36", 0.1, 0.6),
    ),
  ).toMatchObject({
    storeName: "星空工坊星云北岸",
    name: "星空工坊星云北岸",
    purchasePriceCents: 3600,
  });
});
it.each([
  ["北岸公交", "transport"],
  ["北岸便利", "daily"],
  ["北岸食堂", "lunch"],
  ["公交北岸", "transport"],
  ["北岸便利公交", "other"],
  ["北岸通勤", "transport"],
  ["北岸纸巾", "daily"],
  ["北岸星空", "other"],
])("uses independent preset evidence for %s", (name, quickPreset) => {
  expect(
    scan(
      ...wallet,
      line("实付 ¥36", 0.1, 0.18),
      line("商户名称：" + name, 0.1, 0.32),
    ),
  ).toMatchObject({ quickPreset, purchasePriceCents: 3600 });
});

it.each(["午后星空", "月票星空", "街边星空"])(
  "does not infer a scene from incidental text in a seed receipt: %s",
  (name) => {
    expect(
      scan(
        ...wallet,
        line("实付 ¥36", 0.1, 0.18),
        line("商户名称：" + name, 0.1, 0.32),
      ).quickPreset,
    ).toBe("other");
  },
);
it.each(["支付失败", "未结算", "已退款"])(
  "does not ignore a status when help shares its baseline: %s",
  (state) => {
    expect(
      scan(
        ...wallet,
        line("实付 ¥36", 0.1, 0.18),
        ...heading,
        line("交易状态", 0.08, 0.44),
        line(state, 0.45, 0.44),
        line("退款帮助", 0.76, 0.44),
      ),
    ).toMatchObject(review);
  },
);

const equivalentFacts = [
  ["交易状态", "已退款", true],
  ["交易状态", "未结算", true],
  ["交易状态", "支付失败", true],
  ["交易状态", "支付成功", false],
  ["退款金额", "¥5", true],
  ["退款去向", "银行卡尾号1234", true],
  ["商户名称", "冷杉退货岛", false],
  ["菜品", "退款琉光 ×1", false],
] as const;
for (const [key, value, veto] of equivalentFacts) {
  it.each(["售后指南", "退款帮助", "如何申请部分退款"])(
    "keeps " + key + " " + value + " independent of %s across OCR partitions",
    (action) => {
      const prefix = [
        line("美团外卖", 0.08, 0.06),
        line("实付 ¥47", 0.1, 0.18),
        line("付款时间：2026-12-21", 0.1, 0.24),
      ];
      if (key !== "商户名称")
        prefix.push(
          line("商户名称", 0.08, 0.32),
          line("冷杉退货岛", 0.53, 0.32),
        );
      const fact = key + "：" + value;
      const variants = [
        [line(fact, 0.07, 0.47)],
        [line(fact + " " + action, 0.07, 0.47)],
        [line(fact, 0.07, 0.47), line(action, 0.78, 0.47)],
        [
          line(key, 0.07, 0.47),
          line(value, 0.38, 0.47),
          line(action, 0.78, 0.47),
        ],
        [line(key, 0.07, 0.47), line(value + " " + action, 0.38, 0.47)],
        [line(fact, 0.07, 0.47), line(action, 0.78, 0.52)],
        [
          line(key, 0.07, 0.47),
          line(value, 0.07, 0.52),
          line(action, 0.07, 0.57),
        ],
        [line(action, 0.07, 0.47), line(fact, 0.48, 0.47)],
      ];
      for (const cells of variants) {
        const rows = [...prefix, ...cells];
        for (const input of [
          rows,
          rows.slice().reverse(),
          rows.map(({ text }) => line(text, 0, 0, 0, 0)),
        ]) {
          const r = scan(...input);
          expect(r, cells.map((c) => c.text).join(" / ")).toMatchObject({
            purchasePriceCents: veto ? null : 4700,
            reviewReason: veto ? "payment" : null,
            storeName: "冷杉退货岛",
            purchaseDate: "2026-12-21",
            name: "冷杉退货岛",
          });
          expect(JSON.stringify(r)).not.toContain("1234");
        }
      }
    },
  );
}

it.each([
  "交易状态：支付失败",
  "交易状态：已退款",
  "未结算",
  "退款金额¥5",
  "已部分退款",
  "退款成功",
  "退款申请处理中",
  "申请退款成功",
])("retains completed evidence with no delimiter after %s", (fact) => {
  for (const action of ["售后指南", "退款帮助", "如何申请部分退款"]) {
    expect(
      scan(
        ...wallet,
        line("实付 ¥36", 0.1, 0.18),
        ...heading,
        line(fact + action, 0.08, 0.46),
      ),
    ).toMatchObject(review);
  }
});
it.each(["星港咖啡超市", "便利公交出行", "星云机场地铁餐厅"])(
  "does not rank conflicting categories for %s",
  (name) => {
    expect(
      scan(
        ...wallet,
        line("实付 ¥36", 0.1, 0.18),
        line("商户名称：" + name, 0.1, 0.32),
      ),
    ).toMatchObject({ quickPreset: "other", suggestedTags: [] });
  },
);

const roleBill = [...wallet, line("实付 ¥36", 0.1, 0.18), ...heading];
const settled = { ...review, purchasePriceCents: 3600, reviewReason: null };
it.each([
  "部分退款",
  "全额退款",
  "退款到账",
  "已部分退款",
  "未结算",
  "支付失败",
  "支付成功",
])(
  "binds the status value %s before interpreting adjacent controls",
  (state) => {
    const key = "交易状态";
    for (const action of ["售后指南", "退款帮助"]) {
      const fused = state + action;
      const layouts = [
        [line(key + "：" + fused, 0.05, 0.46)],
        [line(key, 0.05, 0.46), line(fused, 0.37, 0.46)],
        [line(key, 0.05, 0.46), line(fused, 0.37, 0.51)],
        [
          line(key, 0.05, 0.46),
          line(state, 0.37, 0.46),
          line(action, 0.67, 0.46),
        ],
        [line(key + "：" + state, 0.05, 0.46), line(action, 0.67, 0.46)],
        [line(key + "：" + fused + " 银行卡尾号1234", 0.05, 0.88)],
      ];
      for (const layout of layouts) {
        const rows = [...roleBill, ...layout];
        for (const input of [
          rows.slice().reverse(),
          rows.map(({ text }) => line(text, 0, 0, 0, 0)),
        ]) {
          const r = scan(...input);
          expect(r, layout.map((l) => l.text).join("/")).toMatchObject(
            state === "支付成功" ? settled : review,
          );
          expect(JSON.stringify(r)).not.toContain("1234");
        }
      }
    }
  },
);
it.each([
  ["部分退款", "规则"],
  ["全额退款", "说明"],
  ["退款到账", "时间说明"],
  ["支付失败", "原因说明"],
  ["未结算", "常见问题"],
])(
  "reassembles a help topic %s without cancelling other evidence",
  (topic, ending) => {
    for (const h of [0.016, 0.03]) {
      const y = 0.89;
      for (const guide of [
        [line(topic + ending, 0.1, y, 0.44, h)],
        [line(topic, 0.1, y, 0.2, h), line(ending, 0.3 + h * 0.7, y, 0.22, h)],
      ]) {
        expect(scan(...roleBill, ...guide.reverse())).toMatchObject(settled);
        for (const fact of [
          "交易状态：部分退款",
          "退款去向：银行卡尾号1234",
          "退款金额 ¥5",
        ]) {
          const r = scan(...roleBill, line(fact, 0.07, 0.58), ...guide);
          expect(r).toMatchObject(review);
          expect(JSON.stringify(r)).not.toContain("1234");
        }
      }
    }
  },
);
it.each([
  "已退款",
  "未结算",
  "支付失败",
  "交易状态：部分退款",
  "退款金额 ¥5",
  "退款去向：银行卡尾号1234",
])(
  "does not merge the independent low fact %s into another control",
  (fact) => {
    for (const [x, y] of [
      [0.68, 0.89],
      [0.08, 0.94],
    ]) {
      const r = scan(
        ...roleBill,
        line(fact, 0.08, 0.89, 0.32),
        line("售后指南", x, y),
      );
      expect(r).toMatchObject(review);
      expect(JSON.stringify(r)).not.toContain("1234");
    }
  },
);
it.each(["支付失败", "未结算"])(
  "does not bind a detached guide to an empty status key: %s",
  (topic) => {
    const prefix = [...roleBill, line("交易状态", 0.08, 0.49)];
    for (const guide of [
      [line(topic + "原因说明", 0.1, 0.89)],
      [line(topic, 0.1, 0.89, 0.17), line("原因说明", 0.28, 0.89)],
    ]) {
      expect(scan(...prefix, ...guide)).toMatchObject({
        ...review,
        evidence: { paymentStatus: "unknown" },
      });
    }
  },
);
it("distinguishes contiguous and detached controls at varying text scales", () => {
  for (const height of [0.016, 0.025, 0.04]) {
    const topic = line("未结算", 0.1, 0.66, 0.18, height);
    for (const [gap, expected] of [
      [height * 0.6, settled],
      [height * 5, review],
    ] as const) {
      expect(
        scan(
          ...roleBill,
          topic,
          line("常见问题", 0.28 + gap, 0.66, 0.2, height),
        ),
      ).toMatchObject(expected);
    }
  }
});
it("does not reinterpret an action as the value of an empty or successful status", () => {
  for (const prefix of ["交易状态：", "交易状态：支付成功"]) {
    expect(
      scan(...roleBill, line(prefix + "如何申请部分退款", 0.08, 0.5)),
    ).toMatchObject(
      prefix.endsWith("：")
        ? { ...review, evidence: { paymentStatus: "unknown" } }
        : settled,
    );
  }
});
it("preserves a completed refund in a masked low control", () => {
  const result = scan(
    ...roleBill,
    line("已退款（银行卡尾号1234）售后指南", 0.08, 0.88),
  );
  expect(result).toMatchObject(review);
  expect(JSON.stringify(result)).not.toContain("1234");
});
