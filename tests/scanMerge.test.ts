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
