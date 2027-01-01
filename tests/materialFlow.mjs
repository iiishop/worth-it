import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
page.setDefaultTimeout(6500);
const button = (name) => page.getByRole("button", { name, exact: true }).last();
const tap = async (...names) => {
  for (const name of names) await button(name).tap();
};
const gpu = page.locator('[aria-label="卡面材质"] > canvas');
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  await page.locator(".dock .add").tap();
  await tap("添加账户");
  await page.getByLabel("账户名称").fill("合成账户");
  await page.getByLabel("初始余额").fill("100");
  await tap("保存");
  await gpu.waitFor({ state: "visible" });
  await tap("卡面工艺", "镭射冷烫描边");
  await page.getByLabel("光泽").press("Home");
  await tap("保存工艺");
  await button("保存工艺").waitFor({ state: "detached" });
  await tap("收回卡片");
  assert.equal(await gpu.count(), 0);
  await page.reload();
  await reveal(page);
  await tap("财务", "卡包与账户");
  await page.locator(".wi-face").tap();
  await tap("卡面工艺");
  assert.equal(
    await button("镭射冷烫描边").getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.getByLabel("光泽").inputValue(), "0");
  await tap("取消");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gpu.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await gpu.waitFor({ state: "visible" });
  await tap("收回卡片");
  await gpu.waitFor({ state: "detached" });
  await page.reload();
  await reveal(page);
  await tap("新增记录", "记好物");
  const form = page.locator(".layer:not([inert])");
  await form.locator("input[name=name]").fill("合成肖像");
  await form.locator("input[name=paid]").fill("10");
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#d59d82";
    ctx.fillRect(0, 0, c.width, c.height);
    return c.toDataURL().split(",")[1];
  });
  await form
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "test.png",
      mimeType: "image/png",
      buffer: Buffer.from(data, "base64"),
    });
  await form.locator(".preview img").waitFor();
  await page.getByRole("button", { name: /^分类 / }).click();
  await tap("数码", "保存");
  const card = page.locator(".card", { hasText: "合成肖像" });
  await card.click();
  await gpu.waitFor({ state: "visible" });
  await tap("卡面工艺", "香槟浮雕烫金");
  assert(await page.getByLabel("浮雕", { exact: true }).isDisabled());
  await tap("保存工艺");
  await button("保存工艺").waitFor({ state: "detached" });
  await page.reload();
  await reveal(page);
  await card.click();
  await tap("卡面工艺");
  assert.equal(
    await button("香槟浮雕烫金").getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page.getByLabel("浮雕", { exact: true }).inputValue(),
    "0",
  );
  assert(await page.getByLabel("浮雕", { exact: true }).isDisabled());
  await page.reload();
  await reveal(page);
  await tap("设置");
  await tap("手感与卡面");
  await page.getByRole("switch", { name: "卡面工艺" }).click();
  await tap("物品");
  await card.click();
  await page.locator(".detail .cover img").waitFor();
  assert.equal(await page.locator(".detail canvas").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS + wallet, finish persistence, reduced motion and release");
} catch (e) {
  console.error((await page.locator("body").ariaSnapshot()).slice(-700));
  throw e;
} finally {
  await browser.close();
  await server.close();
}
