import { preview } from "vite";
import { chromium } from "playwright";
import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(4500);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).last().tap();
  const open = async () => {
    await reveal(page);
    await click("设置");
    await click("账户与卡包");
  };
  const fill = (name, value) => page.getByLabel(name).last().fill(value);
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  await click("统计");
  await click("净资产视角");
  await page.getByRole("button", { name: /累计现金结余.*添加账户/ }).tap();
  await click("创建第一张卡");
  await fill("账户名称", "合成钱包");
  await fill("初始余额", "0");
  await click("保存");
  await click("编辑");
  await fill("账户名称", "月光");
  await click("保存");
  await page.locator(".wi-face", { hasText: "月光" }).waitFor();
  await click("＋口袋");
  await fill("口袋名称", "备用");
  await fill("初始余额", "0");
  await click("保存");
  await page.locator(".wi-pocket", { hasText: "备用" }).waitFor();
  await click("管理口袋");
  await click("删除口袋");
  await click("确认删除");
  await page
    .locator(".wi-pocket", { hasText: "备用" })
    .waitFor({ state: "detached" });
  await click("收回卡片");
  await click("管理");
  await click("归档");
  await click("确认归档");
  await page.locator(".wi-empty").waitFor();
  await page.reload();
  await open();
  await click("管理");
  await click("恢复账户");
  await page.locator(".wi-management section", { hasText: "默认" }).waitFor();
  await click("取消");
  await page.locator(".wi-face", { hasText: "月光" }).waitFor();
  assert.equal(await page.locator(".wi-face").count(), 1);
  console.log(
    "PASS empty, create, edit, add/delete pot, archive, reload, restore",
  );
} finally {
  await browser.close();
  await server.close();
}
