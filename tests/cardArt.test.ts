import "fake-indexeddb/auto";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Library } from "../src/data/library";
import * as vision from "../src/services/vision/client";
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
  const send = vi.spyOn(vision, "runVisionTask");
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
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
  expect(send).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  vi.mocked(createImageBitmap).mockRejectedValue(new Error("corrupt"));
  await db.importBackup(full);
  expect(await db.cardArt.count()).toBe(0);
  expect(await db.accounts.count()).toBe(1);
});
it("protects portraits from local pixel statistics through restore", async () => {
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1;
      naturalHeight = 1;
      async decode() {}
    },
  );
  vi.spyOn(document, "createElement").mockReturnValue({
    getContext: () => ({
      drawImage: vi.fn(),
      getImageData: () => ({ width: 1, height: 1, data: [220, 170, 135, 255] }),
    }),
    toDataURL: () => picture,
  } as unknown as HTMLCanvasElement);
  await db.setCardArt(bank.id, file);
  const full = await (await db.prepareFullBackup()).export(true);
  await db.importBackup(full);
  expect((await db.accounts.get(bank.id))?.cardFinish).toMatchObject({
    portraitProtected: true,
    normalStrength: 0,
  });
});
