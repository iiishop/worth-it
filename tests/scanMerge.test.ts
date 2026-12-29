import { expect, it } from "vitest";
import { startDraft, edit, applyScan, validate } from "../src/pages/workflow";
import { entryTask } from "../src/services/visionTasks/entryTask";
import { safe } from "../src/pages/Crop";
const today = "2026-12-26";
const camera = entryTask.parseOutput(
  { kind: "photo", items: [] },
  { taskId: "entry", model: "test" },
);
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
it("protects existing records, cleared fields, and empty suggestions", () => {
  const { item } = validate(applyScan(startDraft(today), order), today);
  expect(
    validate(applyScan(startDraft(today, item), camera), today).item.name,
  ).toBe(item.name);
  expect(applyScan(edit(startDraft(today), { paid: "" }), order).paid).toBe("");
  expect(applyScan(startDraft(today), camera).name).toBe("");
});
it("blocks partial overlap with known private regions", () => {
  const box = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
  expect(safe(box, [{ ...box, x: 0.29 }])).toBe(false);
  expect(safe(box, [{ ...box, x: 0.31 }])).toBe(true);
});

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

it("preserves product cover and payment date when name suggests instant expense", () => {
  const result = entryTask.parseOutput(
    {
      kind: "order",
      items: [{ name: "咖啡" }],
      currency: "CNY",
      paidAmount: "41.60",
      paidDate: "2026-03-12",
      orderDate: "2026-03-11",
    },
    { taskId: "entry", model: "test" },
  );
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
it("applies yen only to yen drafts without scaling twice", () => {
  const yen = {
    ...order,
    priceCurrency: "JPY" as const,
    purchasePriceCents: 230,
  };
  expect(applyScan(startDraft(today), yen).paid).toBe("");
  expect(applyScan({ ...startDraft(today), currency: "JPY" }, yen).paid).toBe(
    "230",
  );
});
it("keeps the order cover for a wallet channel and classifies consumables", () => {
  const base = startDraft(today);
  expect(
    applyScan(base, { ...order, channel: "微信支付" }, "cover"),
  ).toMatchObject({ kind: "durable", image: "cover" });
  expect(applyScan(base, { ...order, name: "抽纸" }).kind).toBe("consumable");
});
