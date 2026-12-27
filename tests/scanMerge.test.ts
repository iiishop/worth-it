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

import { ambiguousOrder } from "../src/services/orderScreenshotParser";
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
    thumbnailCropBox: { x: 0.03, y: 0.28 },
  });
  expect(r.thumbnailCropBox?.width).toBeCloseTo(0.21);
  expect(r.thumbnailCropBox?.height).toBeCloseTo(0.105);
  expect(
    parse([
      { text: "联系人", box: { x: 0.06, y: 0.3, width: 0.1, height: 0.019 } },
    ]).thumbnailCropBox,
  ).toBeNull();
});
