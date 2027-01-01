import { checkStartupRecovery } from "./startupRecovery.mjs";
import { checkCover, checkLiving, checkReturn } from "./startupLiving.mjs";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";
import { checkCash } from "./checkCash.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const url = server.resolvedUrls.local[0];
const profile = await mkdtemp(join(tmpdir(), "worthit-startup-"));
async function launch() {
  const context = await chromium.launchPersistentContext(profile, {
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
  });
  await context.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  return context;
}
let context = await launch();
const errors = [];
async function start(date = "2026-04-08") {
  const p = await context.newPage();
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.clock.setFixedTime(new Date(date + "T05:00:00Z"));
  await p.goto(url);
  await reveal(p);
  return p;
}
let page;
const button = (name) => page.getByRole("button", { name, exact: true }).last();
async function tap(...names) {
  for (const name of names) await button(name).click();
}
const total = () =>
  page.locator(".living .startup-total .sr-only").textContent();
async function detail(scope = page.locator(".living")) {
  await scope.locator(".startup-row").filter({ hasText: "耐用品" }).click();
  await page.locator(".startup-link").filter({ hasText: "合成耳机" }).click();
  await page.getByRole("dialog", { name: "物品详情" }).waitFor();
}
async function refund(amount, left) {
  await tap("记录退款");
  await page.getByLabel(/退款金额/).fill(amount);
  await button("确认退款到账").evaluate((b) => {
    b.click();
    b.click();
  });
  await page
    .locator(".purchase-record")
    .getByText(/剩余可退/)
    .filter({ hasText: left })
    .waitFor();
}
try {
  const browser = await chromium.launch();
  try {
    await checkStartupRecovery(browser, url);
    const mobile = await browser.newPage({
      viewport: { width: 412, height: 892 },
      timezoneId: "Asia/Shanghai",
      isMobile: true,
      hasTouch: true,
    });
    mobile.setDefaultTimeout(5000);
    mobile.on("pageerror", (e) => errors.push(e.message));
    await mobile.route("**/*", (r) =>
      r.request().url().startsWith(url) ? r.continue() : r.abort(),
    );
    await mobile.clock.setFixedTime(new Date("2026-12-29T05:00:00Z"));
    await mobile.goto(url);
    await checkLiving(mobile, "2026-12-29");
  } finally {
    await browser.close();
  }
  page = await start();
  await tap("新增记录", "记好物");
  await page.locator("input[name=name]").fill("合成耳机");
  await page.locator("input[name=paid]").fill("180");
  await tap("保存", "统计", "总账视角");
  assert.equal(await total(), "¥0.34");
  await checkCash(page, "¥180.00");
  await tap("统计筛选", "本年", "应用");
  assert.equal(await total(), "¥0.34");
  await detail();
  await refund("30", "150.00");
  await refund("50", "100.00");
  assert.equal(await button("记录退款").count(), 1);
  await tap("记录退款");
  await page.getByLabel(/退款金额/).fill("100.01");
  assert(await button("确认退款到账").isDisabled());
  await tap("取消", "返回", "返回总账");
  assert.equal(await total(), "¥0.19");
  await checkCash(page, "¥180.00");
  await tap("设置");
  await tap("本地备份");
  const download = page.waitForEvent("download");
  await tap("导出 JSON");
  const backup = await readFile(await (await download).path());
  const rows = JSON.parse(backup).cashFlows.filter(
    (f) => f.category === "refund",
  );
  assert.deepEqual(rows.map((f) => f.amountCents).sort(), [3000, 5000]);
  assert.equal(new Set(rows.map((f) => f.id)).size, 2);
  await context.close();
  context = await launch();
  // Cold start exactly 30 civil days after the purchase and two refunds.
  page = await start("2026-05-08");
  await tap("统计", "总账视角");
  const change = page.locator(".living .startup-change");
  assert.match(await change.innerText(), /比 30 天前.*−¥0.01/s);
  await change.click();
  const sheet = page.getByRole("dialog", { name: "近 30 天成本变化" });
  assert.match(await sheet.innerText(), /¥0.19 → ¥0.18/);
  assert.match(await sheet.innerText(), /自然衰减/);
  const credits = sheet
    .locator(".startup-link")
    .filter({ hasText: "关联退款" });
  assert.equal(await credits.count(), 2);
  await credits.first().click();
  const flow = page.getByRole("dialog", { name: "流水详情" });
  await checkCover(page, "关联退款", "流水详情");
  await flow.getByText("查看关联物品").click();
  await checkCover(page, "退款关联物品");
  await tap("返回");
  await checkReturn(page, sheet, "退款关联物品");
  assert.equal(await credits.count(), 2);
  await credits.first().click();
  await flow.getByRole("button", { name: "完成" }).click();
  await flow.waitFor({ state: "detached" });
  await sheet.locator(".startup-link").filter({ hasText: "合成耳机" }).click();
  await checkCover(page, "变化原单");
  await tap("返回");
  await checkReturn(page, sheet, "变化原单");
  await tap("返回总账");
  await page.close();
  page = await start();
  await tap("统计", "总账视角");
  await page
    .locator(".living .startup-change")
    .filter({ hasText: "暂无可比数据" })
    .waitFor();
  assert.equal(await total(), "¥0.19");
  await detail();
  const undo = page
    .locator(".purchase-record .between")
    .filter({ hasText: "50.00" })
    .getByRole("button", { name: "撤销退款" });
  await undo.evaluate((b) => {
    b.click();
    b.click();
  });
  await page
    .locator(".purchase-record")
    .getByText(/剩余可退/)
    .filter({ hasText: "150.00" })
    .waitFor();
  await tap("返回", "返回总账");
  assert.equal(await total(), "¥0.28");
  await tap("用本人估算看今日回本", "开始设置");
  await page.getByLabel("税后到手", { exact: true }).fill("12000");
  await tap("保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await tap("返回");
  const targets = page.locator(".salary-targets");
  await targets.waitFor();
  assert.match(await targets.innerText(), /本人今日估算 ¥0\.28/);
  assert.equal(await targets.locator("progress").count(), 2);
  assert.match(await targets.innerText(), /含休息日的工作日目标 ¥0\.41/);
  assert.doesNotMatch(await targets.innerText(), /× 30 ÷ 21/);
  await tap("分摊休息日 展开");
  assert.match(await targets.innerText(), /¥0\.2846 × 30 ÷ 21 ≈ ¥0\.41/);
  assert.equal(await targets.locator("progress").count(), 2);
  await tap(
    "分摊休息日 收起",
    "分摊休息日 展开",
    "返回",
    "用本人估算看今日回本",
  );
  await targets.locator("progress").nth(1).waitFor();
  await targets.getByRole("button", { name: /本人今日估算/ }).click();
  assert.equal(
    await page.locator(".payPage .startup-total .sr-only").textContent(),
    "¥0.28",
  );
  assert.equal(await page.locator(".payPage .startup-payments").count(), 0);
  await tap("返回", "开机成本 · 本人今日估算");
  await detail(page.locator(".payPage"));
  await button("记录退款").click({ timeout: 2000 });
  await tap("取消", "返回", "返回本人估算", "返回", "返回", "设置");
  await tap("本地备份");
  await page.locator(".preferences input[type=file]").setInputFiles({
    name: "same.json",
    mimeType: "application/json",
    buffer: backup,
  });
  await tap("确认替换本机数据");
  await page.locator(".sheet").waitFor({ state: "detached" });
  await page.reload();
  await tap("统计", "总账视角");
  assert.equal(await total(), "¥0.19");
  await detail();
  assert.equal(await page.getByRole("button", { name: "撤销退款" }).count(), 2);
  await tap("编辑");
  await page.locator("input[name=name]").fill("合成耳机改名");
  await tap("保存");
  await page.locator(".editorHeader").waitFor({ state: "detached" });
  await tap("返回");
  await page
    .locator(".startup-link")
    .filter({ hasText: "合成耳机改名" })
    .click();
  // Two independent clients see the same remaining balance. Only one
  // confirmation may consume it, even if both events beat the live query.
  const peer = await start();
  await peer.locator(".card").filter({ hasText: "合成耳机改名" }).click();
  for (const client of [page, peer]) {
    const press = (name) =>
      client.getByRole("button", { name, exact: true }).click();
    await press("记录退款");
    await press("全额退剩余");
    assert.equal(await client.getByLabel(/退款金额/).inputValue(), "100.00");
  }
  await Promise.all(
    [peer, page].map((client) =>
      client
        .getByRole("button", { name: "确认退款到账" })
        .evaluate((b) => b.click()),
    ),
  );
  for (const client of [page, peer]) {
    await client
      .locator(".purchase-record")
      .getByText(/剩余可退/)
      .filter({ hasText: "¥0.00" })
      .waitFor();
    assert.equal(
      await client.getByRole("button", { name: "撤销退款" }).count(),
      3,
    );
  }
  await peer.close();
  if (await button("取消").count()) await tap("取消");
  assert.equal(await button("记录退款").count(), 0);
  await tap("返回", "返回总账");
  assert.equal(await total(), "¥0.00");
  await checkCash(page, "¥180.00");
  assert.deepEqual(errors, []);
  console.log(
    "offline purchase, filters, contribution, duplicate refund, reopen, undo, salary and restore passed",
  );
} catch (e) {
  console.error(errors, (await page?.locator("body").innerText())?.slice(-450));
  throw e;
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
  await server.close();
}
