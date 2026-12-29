import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  timezoneId: "Asia/Shanghai",
  reducedMotion: "reduce",
});
const page = await context.newPage();
page.setDefaultTimeout(4500);
const url = server.resolvedUrls.local[0];
const button = (name) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const tap = async (...names) => {
  for (const name of names) await button(name).click();
};
const fill = (name, value) =>
  page.getByLabel(name, { exact: true }).fill(value);
const twice = (name) =>
  button(name).evaluate((el) => {
    el.click();
    el.click();
  });
const summary = async (text) =>
  page.locator(".poolPreview").filter({ hasText: text }).waitFor();
const read = () =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    const stores = ["pools", "cashFlows", "potBalances"];
    const tx = db.transaction(stores);
    const results = await Promise.all(
      stores.map(
        (name) =>
          new Promise((resolve) => {
            const r = tx.objectStore(name).getAll();
            r.onsuccess = () => resolve(r.result);
          }),
      ),
    );
    db.close();
    return results;
  });
async function seed() {
  const db = await new Promise((resolve) => {
    const r = indexedDB.open("WorthIt");
    r.onsuccess = () => resolve(r.result);
  });
  const tx = db.transaction(
    ["accounts", "pots", "potBalances", "fxCache"],
    "readwrite",
  );
  tx.objectStore("accounts").add({
    id: "bank",
    name: "远山",
    type: "debit",
    themeToken: "metal",
    order: 0,
    isDefault: true,
    archived: false,
  });
  tx.objectStore("pots").add({
    id: "dev",
    accountId: "bank",
    name: "开发",
    isPrimary: true,
    defaultApyBps: 0,
    interestMode: "none",
    order: 0,
  });
  tx.objectStore("potBalances").add({
    id: "usd",
    potId: "dev",
    balanceCents: 8000,
    currency: "USD",
    updatedAt: 1,
  });
  tx.objectStore("fxCache").put({
    currency: "USD",
    baseCurrency: "CNY",
    date: "2026-12-27",
    checkedOn: "2026-12-27",
    rateToBase: "7.2",
  });
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
  db.close();
}
async function open(name) {
  await fill("额度池名称", name);
  await fill("期初日期", "2026-12-02");
}
async function rate() {
  await tap("微调汇率");
  await fill("1 USD 等于多少 CNY", "7.2");
  await tap("应用本笔");
}
async function check(balance, date, usd = false) {
  await tap("校准当前余额");
  if (date) await fill("盘点日期", date);
  await fill("当前余额 · " + (usd ? "USD" : "CNY"), balance);
  if (usd) await rate();
}
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  await page.clock.setFixedTime(new Date("2026-12-27T04:00Z"));
  await page.goto(url);
  await reveal(page);
  const goods = () =>
    page.locator(".overview > .money .sr-only").first().textContent();
  const baseline = await goods();
  await tap("消耗", "新增记录");
  await open("地铁卡");
  await tap("创建额度池");
  for (const date of ["2026-12-02", "2026-12-22"]) {
    await tap("记一笔充值");
    await fill("充值日期", date);
    await fill("充值金额 · CNY", "100");
    await summary(date.endsWith("02") ? "待估算" : "预计剩 ¥75.00");
    await twice("保存充值");
    await button("记一笔充值").waitFor();
  }
  await summary("约 15 天");
  await check("50");
  await summary("累计消耗 ¥150.00");
  await summary("2027-01-04");
  await tap("返回", "校准当前余额");
  await summary("总体日均 ¥6.00");
  await tap("保存盘点");
  await summary("约 8 天");
  await tap("返回");
  await button(/地铁卡.*剩余 ¥50.00.*约 8 天/).waitFor();
  await tap("好物");
  assert.equal(await goods(), baseline);
  await tap("统计", "总账视角");
  assert.equal(
    await page.locator(".sunrise .display .sr-only").first().textContent(),
    "¥6.00",
  );
  await page
    .locator(".sunrise")
    .getByText(/储值额度池/)
    .waitFor();
  assert.doesNotMatch(await page.locator(".sunrise").innerText(), /固定扣费/);
  await page.reload();
  await reveal(page);
  await tap("消耗", /地铁卡.*约 8 天/);
  await summary("2027-01-04");
  await page.clock.setFixedTime(new Date("2026-12-28T04:00Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await summary("预计剩 ¥44.00");
  await tap("返回");
  await button(/地铁卡.*约 7 天/).waitFor();
  await page.clock.setFixedTime(new Date("2026-12-27T04:00Z"));
  await page.evaluate(seed);
  await page.reload();
  await reveal(page);
  await tap("新增记录", "储值额度池");
  await open("API");
  await tap("池币种 CNY", /USD/);
  await fill("期初余额 · USD", "100");
  await rate();
  await tap("创建额度池");
  await check("64.40", "2026-12-22", true);
  await tap("保存盘点");
  await check("50", null, true);
  await tap("保存盘点");
  await summary("较快 44%");
  await tap("记一笔充值");
  await fill("充值金额 · USD", "90");
  await tap(/付款账户/, /远山/);
  assert(await button("保存充值").isDisabled());
  await fill("充值金额 · USD", "20");
  await summary("折合 ¥144.00");
  await summary("按近期日均 $2.88 估算");
  await summary("约 24 天");
  assert.equal((await read())[2][0].balanceCents, 8000);
  await twice("保存充值");
  await summary("剩余 $70.00");
  let [pools, flows, slots] = await read();
  assert.equal(flows.length, 3);
  assert.equal(slots[0].balanceCents, 6000);
  const api = pools.find((p) => p.name === "API");
  assert.equal(api.topUps[0].lockedRate, "7.2");
  assert.equal(api.topUps[0].sequence, 1);
  await tap(/充值.*20\.00.*远山/);
  await fill("充值金额 · USD", "30");
  await tap("保存充值");
  await summary("剩余 $80.00");
  assert.equal((await read())[2][0].balanceCents, 5000);
  await tap("撤销");
  await summary("剩余 $70.00");
  await tap(/充值.*20\.00.*远山/, "撤销这笔记录", "确认撤销");
  await summary("剩余 $50.00");
  [, flows, slots] = await read();
  assert.equal(slots[0].balanceCents, 8000);
  assert.equal(flows.length, 2);
  await tap("撤销");
  await summary("约 24 天");
  await page.reload();
  await reveal(page);
  await tap("消耗", /API.*24 天.*2\.00/);
  await summary("剩余 $70.00");
  // A second viewer saves after the first one has opened its draft.
  await tap("记一笔充值");
  await fill("充值金额 · USD", "10");
  const other = await page.context().newPage();
  other.setDefaultTimeout(4500);
  await other.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  await other.clock.setFixedTime(new Date("2026-12-27T04:00Z"));
  await other.goto(url);
  await reveal(other);
  for (const name of ["消耗", /API.*24 天/, "校准当前余额"])
    await other
      .getByRole("button", { name, exact: typeof name === "string" })
      .click();
  await other.getByLabel("当前余额 · USD").fill("60");
  await other.getByRole("button", { name: "保存盘点" }).click();
  await other.locator(".poolPage").getByText("剩余 $60.00").waitFor();
  await other.close();
  await tap("保存充值");
  await page.getByText(/记录已变化/).waitFor();
  assert.equal(await page.getByLabel("充值金额 · USD").inputValue(), "10");
  await tap("返回");
  await summary("剩余 $60.00");
  await tap("返回", "设置");
  const download = page.waitForEvent("download");
  await tap("导出 JSON");
  const buffer = await readFile(await (await download).path());
  const backup = JSON.parse(buffer);
  assert.equal(backup.version, 9);
  assert.equal(backup.pools.length, 2);
  assert.equal(backup.pools.find((p) => p.name === "API").topUps.length, 1);
  await page
    .locator(".preferences input[type=file]")
    .setInputFiles({ name: "pool.json", mimeType: "application/json", buffer });
  await tap("确认替换本机数据");
  await reveal(page);
  await tap("物品", "消耗", /API.*60.00/);
  await summary("剩余 $60.00");
  const [restored, ledger, wallet] = await read();
  assert.equal(restored.length, 2);
  assert.equal(ledger.length, 3);
  assert.equal(wallet[0].balanceCents, 6000);
  assert.deepEqual(errors, []);
  console.log(
    "Pool creation, local date, costs, locked USD payment, edit, reversal and reload passed",
  );
} finally {
  await browser.close();
  await server.close();
}
