import { detectProductImageBounds } from "../src/services/thumbnailCropper";
import { expect, it } from "vitest";
import { startDraft, edit, applyScan, validate } from "../src/pages/workflow";
import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import { safe } from "../src/pages/Crop";
const today = "2026-12-26";
const camera = parseOrderScreenshot({
  lines: [],
  imageWidth: 640,
  imageHeight: 640,
  imageLabels: [{ label: "Camera", confidence: 0.94 }],
});
const order = {
  ...camera,
  recognitionMode: "order_screenshot" as const,
  name: "合成耳机",
  channel: "京东",
  purchasePriceCents: 0,
  priceCurrency: "CNY" as const,
  purchaseDate: "2025-01-01",
};
it("releases values owned by a previous image without changing explicit edits", () => {
  const first = applyScan(startDraft(today), order, "cropped");
  expect(first.paid).toBe("0.00");
  const next = applyScan(
    edit(first, { image: "", name: "手填", ownerId: "partner" }),
    camera,
    "new",
  );
  expect(next).toMatchObject({
    name: "手填",
    date: today,
    ownerId: "partner",
    channel: "其他",
    image: "",
    paid: "",
  });
  expect(validate(next, today).errors.paid).toBeDefined();
});
it("protects existing records, cleared fields, and low confidence suggestions", () => {
  const { item } = validate(applyScan(startDraft(today), order), today);
  expect(
    validate(applyScan(startDraft(today, item), camera), today).item.name,
  ).toBe(item.name);
  expect(applyScan(edit(startDraft(today), { paid: "" }), order).paid).toBe("");
  expect(
    applyScan(startDraft(today), { ...camera, confidence: 0.65 }).name,
  ).toBe("");
});
it("blocks partial overlap with known private regions", () => {
  const box = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
  expect(safe(box, [{ ...box, x: 0.29 }])).toBe(false);
  expect(safe(box, [{ ...box, x: 0.31 }])).toBe(true);
});

function receipt(rows: string[]) {
  return parseOrderScreenshot({
    imageWidth: 480,
    imageHeight: 800,
    lines: rows.map((text, i) => ({
      text,
      box: { x: 0.35, y: 0.1 + i * 0.055, width: 0.45, height: 0.03 },
    })),
  });
}
function ambiguousOrder(rows: string[]) {
  return !!receipt(rows).reviewReason;
}
it.each([
  ["¥44 ×2"],
  ["蓝色 ×2"],
  ["¥44 × 2"],
  ["×", "2"],
  ["数量：", "２"],
  ["¥44", "×", "2"],
  ["¥44 ×1", "合成键盘", "¥44 ×1"],
  ["×1", "第二件商品", "×1"],
  ["×2", "共1件"],
  ["共2件", "×1"],
  ["¥44", "合成键盘", "¥44"],
  ["实付款 ¥44"],
  ["×"],
  ["合并付款"],
])("blocks ambiguous item rows %j", (...parts: string[]) => {
  const r = receipt([
    "京东",
    "合成耳机",
    ...parts,
    "实付款 ¥88",
    "下单时间 2026-01-01",
  ]);
  expect(r.reviewReason).toBeTruthy();
  expect(r.purchasePriceCents).toBeNull();
  expect(r.thumbnailCropBox).toBeNull();
});
it.each(["合成餐具3件套", "合成耳机", "餐具三件套", "地毯 2×3米"])(
  "keeps one purchased bundle %s",
  (name) => {
    const lines = ["京东", name, "蓝色 ×1", "共1件", "实付款 ¥88"];
    const one = receipt(lines);
    expect(one).toMatchObject({ name, purchasePriceCents: 8800 });
    expect(one.reviewReason).toBeFalsy();
    expect(one.thumbnailCropBox).toBeNull();
    expect(one.thumbnailAnchor?.textBox.y).toBeCloseTo(0.155);
    expect(receipt([...lines, "猜你喜欢", "×2", "实付款 ¥999"])).toEqual(one);
  },
);
it("reassembles neighbouring quantity boxes in reading order", () => {
  const line = (text: string, x: number, y: number) => ({
    text,
    box: { x, y, width: 0.08, height: 0.03 },
  });
  const read = (n: string) =>
    parseOrderScreenshot({
      imageWidth: 900,
      imageHeight: 1600,
      lines: [
        line("京东", 0.1, 0.1),
        line("合成耳机", 0.32, 0.2),
        line("¥44", 0.71, 0.2),
        line(n, 0.88, 0.245),
        line("×", 0.8, 0.25),
        line("实付款 ¥88", 0.42, 0.42),
      ],
    });
  expect(read("2")).toMatchObject({
    purchasePriceCents: null,
    thumbnailCropBox: null,
  });
  expect(read("1").purchasePriceCents).toBe(8800);
});
import { clearScan } from "../src/pages/workflow";

it.each([2, 9, 10, 11, 18, 19, 20, 100, 101, 110])(
  "blocks a total for %i products",
  (n) => {
    expect(ambiguousOrder(["共 " + n + " 件", "实付 ¥88"])).toBe(true);
  },
);
it("separates single orders from merged, ambiguous and wrapped OCR", () => {
  for (const line of [
    "共1件",
    "共一件",
    "数量：1",
    "×1",
    "优惠 ¥1",
    "共 01 件",
  ])
    expect(ambiguousOrder([line, "实付款 ¥88"])).toBe(false);
  for (const lines of [
    ["合并付款"],
    ["共", "１０", "件"],
    ["数量:19"],
    ["×2"],
    ["共两件"],
    ["成交价 ¥8 实付 ¥9"],
    ["¥12", "¥88"],
    ["实付 ¥3 ¥8"],
  ])
    expect(ambiguousOrder(lines)).toBe(true);
  expect(ambiguousOrder(["¥99", "¥1", "实付", "88"])).toBe(false);
  expect(ambiguousOrder(["¥99", "实付 ¥88"])).toBe(false);
  expect(ambiguousOrder(["实付 ¥88", "运费 ¥10"])).toBe(false);
  const first = applyScan(startDraft(today), order, "cover");
  expect(clearScan(edit(first, { name: "手改" }))).toMatchObject({
    paid: "",
    image: "",
    name: "手改",
    scan: undefined,
  });
});
it("anchors a two-line product under banners, a protected address and a short merchant", () => {
  const lines = [
    ["KEl Ril令100)", 0.02, 0.28],
    ["5G", 0.06, 0.26],
    ["12 KB/s", 0.06, 0.27],
    ["延误赠券", 0.09, 0.06],
    ["物流提示", 0.13, 0.05],
    ["收货地址：虚构测试路", 0.18, 0.03],
    ["vivo 品牌 >", 0.235, 0.06],
    ["[百亿补贴][品牌]合成手机", 0.28, 0.26],
    ["¥1999", 0.28, 0.81],
    ["白色轻享版", 0.31, 0.26],
    ["×1", 0.34, 0.85],
    ["顺丰包邮 正品险 7天价保", 0.376, 0.26],
    ["实付 ¥1888", 0.49, 0.4],
    ["实付 ¥999", 0.975, 0.31],
  ] as const;
  const parse = (extra: typeof rows = []) =>
    parseOrderScreenshot({
      imageWidth: 1000,
      imageHeight: 2000,
      lines: [...rows, ...extra],
    });
  const rows = lines.map(([text, y, x]) => ({
    text: text as string,
    box: { x: x as number, y: y as number, width: 0.42, height: 0.019 },
  }));
  const r = parse();
  expect(r).toMatchObject({
    name: "合成手机 白色轻享版",
    storeName: "vivo",
    purchasePriceCents: 188800,
    channel: "拼多多",
    suggestedCategoryId: "digital",
    thumbnailAnchor: { textBox: { x: 0.26, y: 0.28 } },
  });
  const pixels = new Uint8ClampedArray(1000 * 2000 * 4).fill(255);
  for (let y = 556; y < 732; y++)
    for (let x = 52; x < 228; x++)
      pixels.set([40, 90, (x + y) % 220, 255], (y * 1000 + x) * 4);
  const detect = (result: typeof r) =>
    result.thumbnailAnchor &&
    detectProductImageBounds(1000, 2000, pixels, result.thumbnailAnchor);
  expect(detect(r)).toEqual({
    x: 0.052,
    y: 0.278,
    width: 0.176,
    height: 0.088,
  });
  const withPayment = parse([
    { text: "微信支付", box: { x: 0.1, y: 0.6, width: 0.2, height: 0.02 } },
  ]);
  expect(withPayment).toMatchObject({ channel: "拼多多", name: r.name });
  expect(detect(withPayment)).toEqual(detect(r));
  expect(
    detect(
      parse([
        { text: "联系人", box: { x: 0.06, y: 0.3, width: 0.1, height: 0.019 } },
      ]),
    ),
  ).toBeNull();
});

it("keeps payment tokens distinct from unit labels and ignores malformed prices", () => {
  expect(receipt(["京东", "合成耳机", "实付 ¥88.00元"])).toMatchObject({
    purchasePriceCents: 8800,
    reviewReason: null,
  });
  expect(receipt(["京东", "合成耳机", "实付 ¥3.141"])).toMatchObject({
    purchasePriceCents: null,
  });
  expect(
    receipt(["京东", "合成耳机", "¥44 ×1 ¥44 ×1", "实付 ¥88"]).reviewReason,
  ).toBe("products");
  expect(
    receipt(["京东", "合成耳机", "收货地址 合成路 ×2", "实付 ¥88"])
      .purchasePriceCents,
  ).toBe(8800);
  expect(
    receipt(["京东", "合成耳机", "×1", "共", "1", "件", "实付款", "88"])
      .purchasePriceCents,
  ).toBe(8800);
  expect(
    receipt(["京东", "合成耳机", "×", "1", "实付 ¥88"]).purchasePriceCents,
  ).toBe(8800);
});

it.each([
  ["合并", "付款"],
  ["合", "并", "支", "付"],
  ["收货地址", "合并", "支付"],
  ["合并支", "付"],
  ["收货地址", "蓝色 x2"],
  ["¥44 X2"],
  ["型号 X200", "数量:2"],
  ["规格 1920×1080", "¥44 ×2"],
  ["合成手机 vivo X200", "蓝色 ×2"],
])(
  "does not use a payment shared across adjacent tokens %j",
  (...parts: string[]) => {
    const r = receipt(["京东", "合成耳机", ...parts, "实付款 ¥88"]);
    expect(r.reviewReason).toBeTruthy();
    expect(r).toMatchObject({
      purchasePriceCents: null,
      thumbnailCropBox: null,
    });
  },
);
it.each([
  "合成手机 vivo X200 ¥99",
  "相框尺寸 20 × 30",
  "设备 3×4×5",
  "工具 2件套",
  "耳机型号 X200",
])("keeps descriptive numbers in %s", (name) => {
  expect(receipt(["京东", name, "共1件", "实付款 ¥88"])).toMatchObject({
    reviewReason: null,
    purchasePriceCents: 8800,
  });
});
it("does not stitch a payment label across a mask or a distant group", () => {
  expect(
    receipt(["京东", "合成耳机", "合并", "收货地址", "付款", "实付 ¥88"])
      .reviewReason,
  ).toBeNull();
  const r = parseOrderScreenshot({
    imageWidth: 720,
    imageHeight: 1600,
    lines: ["合并", "支付", "实付款 ¥88"].map((text, i) => ({
      text,
      box: { x: 0.3, y: 0.1 + i * 0.32, width: 0.2, height: 0.02 },
    })),
  });
  expect(r.reviewReason).toBeNull();
});

// ML Kit can preserve the payment verb while corrupting its qualifier.
// Unclassified payment scope is unsafe even if an amount is legible.
it.each(["台井支付", "未知付款", "跨店支付"])(
  "asks for confirmation for an unresolved payment label %s",
  (label) => {
    expect(receipt(["京东", "合成耳机", label, "实付款 ¥88"])).toMatchObject({
      reviewReason: "payment",
      purchasePriceCents: null,
      thumbnailCropBox: null,
    });
  },
);
it.each(["微信支付", "支付宝付款", "多多支付", "京东支付"])(
  "does not confuse a payment method with payment scope: %s",
  (label) => {
    expect(receipt(["合成耳机", label, "实付款 ¥88"])).toMatchObject({
      reviewReason: null,
      purchasePriceCents: 8800,
    });
  },
);

it("persists edited specs including a deliberate clear across rescans and edits", () => {
  const first = applyScan(
    startDraft(today),
    { ...order, skuSpec: "小号" },
    "first",
  );
  expect(first.skuSpec).toBe("小号");
  const next = applyScan(edit(first, { skuSpec: "手填规格" }), {
    ...order,
    skuSpec: "大号",
  });
  expect(next.image).toBe("");
  const { item } = validate(next, today);
  expect(item.skuSpec).toBe("手填规格");
  const reopened = startDraft(today, item);
  expect(reopened.skuSpec).toBe("手填规格");
  expect(
    validate(
      applyScan(edit(reopened, { skuSpec: "" }), {
        ...order,
        skuSpec: "新规格",
      }),
      today,
    ).item.skuSpec,
  ).toBeUndefined();
});

it("keeps payment time when a private label has no separate value", () => {
  const result = receipt([
    "京东",
    "合成耳机",
    "实付款 ¥88",
    "银行卡尾号",
    "付款时间 2026-01-03",
    "下单时间 2026-01-01",
  ]);
  expect(
    validate(applyScan(startDraft(today), result), today).item.purchaseDate,
  ).toBe("2026-01-03");
});

it("preserves a marketplace product cover even when the name suggests an instant expense", () => {
  const result = receipt([
    "京东超市",
    "手冲咖啡滤壶…",
    "颜色：深蓝色",
    "×1",
    "到手价￥41.60",
    "实付款 共减￥4.30 合计￥41.60",
    "支付方式 微信支付",
    "下单时间 2026-03-11",
    "支付时间 2026-03-12",
  ]);
  const draft = applyScan(startDraft(today), result, "blue");
  expect(result.reviewReason).toBeNull();
  expect(validate(draft, today).item).toMatchObject({
    purchasePrice: 4160,
    itemKind: "durable",
    imageDataUrl: "blue",
    purchaseDate: "2026-03-12",
  });
  expect(
    applyScan(edit(startDraft(today), { kind: "instant" }), result, "blue")
      .kind,
  ).toBe("instant");
});
