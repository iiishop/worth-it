import { parseOrderScreenshot } from "../src/services/orderScreenshotParser";
import "fake-indexeddb/auto";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Library } from "../src/data/library";
import { matchPayment } from "../src/services/paymentMatch";
import * as native from "../src/services/nativeScreenshot";
const bank = {
  id: "b",
  name: "测试银行",
  archived: false,
  isDefault: true,
  order: 0,
  type: "credit",
  themeToken: "metal",
  last4: "0318",
} as const;
let db: Library;
const safe = {
  imageWidth: 100,
  imageHeight: 100,
  lines: [],
  imageLabels: [{ label: "Sky", confidence: 0.9 }],
  ocrComplete: true,
};
const picture = "data:image/jpeg;base64,/9j/2Q==";
const file = new File(["original EXIF"], "private.jpg", { type: "image/jpeg" });
beforeEach(async () => {
  db = new Library("art");
  await db.initialize();
  await db.createAccount(bank, "CNY", 0);
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 2000, height: 1600, close: vi.fn() })),
  );
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => picture,
    }),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.delete();
});
it("keeps only a locally encoded crop and requires consent for full restore", async () => {
  vi.spyOn(native, "recognizeText").mockResolvedValue(safe);
  await db.setCardArt("b", file);
  expect(await db.cardFace("b")).toEqual({
    themeToken: "metal",
    image: picture,
  });
  const redacted = await db.exportBackup();
  expect(redacted).not.toContain(picture);
  const plan = await db.prepareFullBackup();
  expect(plan.images).toEqual([{ accountId: "b", name: bank.name }]);
  expect(plan.warning).toContain("明文");
  await expect(plan.export(false)).rejects.toThrow();
  const full = await plan.export(true);
  expect(full).toContain(picture);
  expect(full).not.toContain("private.jpg");
  await db.setCardArt("b", null);
  expect(await db.cardArt.count()).toBe(0);
  await db.importBackup(full);
  expect((await db.cardFace("b")).image).toEqual(picture);
  await db.importBackup(redacted);
  expect(await db.cardFace("b")).toEqual({ themeToken: "metal" });
  await db.cardArt.put({ accountId: "b", image: "invalid" });
  expect(await db.cardFace("b")).toEqual({ themeToken: "metal" });
  await db.importBackup(full);
  vi.mocked(native.recognizeText).mockResolvedValue(null);
  await db.importBackup(full);
  expect(await db.cardArt.count()).toBe(0);
  expect(await db.accounts.count()).toBe(1);
});
it("refuses sensitive photos and unavailable scans before persistence", async () => {
  const scan = vi.spyOn(native, "recognizeText");
  for (const value of [
    null,
    { ...safe, ocrComplete: false },
    { ...safe, imageLabels: [] },
    ...["Credit card", "Passport", "Screenshot"].map((label) => ({
      ...safe,
      imageLabels: [{ label, confidence: 0.8 }],
    })),
    ...["支付成功", "身份证", "1234 5678 9012 3456"].map((text) => ({
      ...safe,
      lines: [{ text, box: { x: 0, y: 0, width: 1, height: 1 } }],
    })),
  ]) {
    scan.mockResolvedValue(value);
    await expect(db.setCardArt("b", file)).rejects.toThrow();
  }
  expect(await db.cardArt.count()).toBe(0);
});
it("suggests only one matching active slot, never a payment channel alone", async () => {
  const slot = (await db.potBalances.toArray())[0];
  const wallet = {
    ...bank,
    id: "w",
    type: "ewallet",
    name: "微信零钱",
    isDefault: false,
  } as const;
  const w = await db.createAccount(wallet, "CNY", 1);
  const accounts = await db.accounts.toArray(),
    pots = await db.pots.toArray(),
    balances = await db.potBalances.toArray();
  const match = (text: string) =>
    matchPayment([{ text }], { currency: "CNY", accounts, pots, balances });
  expect(match("微信支付 尾号0318")).toEqual([slot.id]);
  expect(match("收货手机尾号0318")).toEqual([]);
  expect(match("订单尾号0318")).toEqual([]);
  expect(match("付款方式：储蓄卡尾号0318")).toEqual([]);
  expect(match("付款方式：信用卡尾号0318")).toEqual([slot.id]);
  expect(match("付款方式：微信支付 收货手机尾号0318")).toEqual([]);
  const parsed = parseOrderScreenshot(
    {
      ...safe,
      lines: [
        { text: "微信支付 尾号0318", box: { x: 0, y: 0, width: 1, height: 1 } },
      ],
    },
    { currency: "CNY", accounts, pots, balances },
  );
  expect(parsed.paymentCandidates).toEqual([slot.id]);
  expect(JSON.stringify(parsed)).not.toContain("0318");
  expect(match("信用卡尾号0318 微信支付零钱")).toEqual([]);
  expect(match("微信支付")).toEqual([]);
  expect(match("微信支付 零钱")).toEqual([w.id]);
  expect(match("支付宝余额")).toEqual([]);
  expect(match("多多支付 余额")).toEqual([]);
  expect(match("尾号0318 尾号1234")).toEqual([]);
  balances.push({ ...slot, id: "second" });
  expect(match("尾号0318")).toHaveLength(2);
});
it("keeps payment values on their baseline and excludes unrelated tails", async () => {
  const slot = (await db.potBalances.toArray())[0];
  const ctx = {
    currency: "CNY" as const,
    accounts: [bank],
    pots: await db.pots.toArray(),
    balances: [slot],
  };
  const line = (text: string, x: number, y: number) => ({
    text,
    box: { x, y, width: 0.15, height: 0.04 },
  });
  expect(
    matchPayment([line("尾号", 0, 0), line("0318", 0, 0.75)], ctx),
  ).toEqual([]);
  expect(
    matchPayment([line("尾号", 0, 0), line("0318", 0.16, 0)], ctx),
  ).toEqual([slot.id]);
  expect(
    matchPayment(
      [
        line("付款方式", 0, 0.2),
        line("尾号0318", 0.6, 0.2),
        line("尾号1111", 0, 0.8),
      ],
      ctx,
    ),
  ).toEqual([slot.id]);
});

it("requires labels even on text-bearing images and preserves portrait protection across restore", async () => {
  const scan = vi
    .spyOn(native, "recognizeText")
    .mockResolvedValue({
      ...safe,
      imageLabels: [{ label: "Portrait", confidence: 0.91 }],
    });
  await db.setCardArt(bank.id, file);
  expect(scan).toHaveBeenCalledWith(
    expect.objectContaining({ includeLabels: true, requireLabels: true }),
  );
  const full = await (await db.prepareFullBackup()).export(true);
  expect(full).not.toContain("Portrait");
  await db.importBackup(full);
  expect((await db.accounts.get(bank.id))?.cardFinish).toMatchObject({
    portraitProtected: true,
    normalStrength: 0,
  });
});
