import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { preview } from "vite";
import { background, reveal } from "./reveal.mjs";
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
  page.getByRole("dialog").getByLabel(name, { exact: true }).fill(value);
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
  await open("公交卡");
  await tap("返回", "新增记录");
  const name = page.getByRole("textbox", { name: "额度池名称" });
  assert.equal(await name.inputValue(), "公交卡");
  await tap("清空草稿");
  assert.equal(await name.inputValue(), "");
  await open("公交卡");
  await tap("创建额度池", "编辑");
  await fill("额度池名称", "通勤卡");
  await page.getByRole("combobox", { name: "归属" }).selectOption("partner");
  const category = await page
    .getByRole("combobox", { name: "分类" })
    .selectOption({ index: 1 });
  const [[created]] = await read();
  await tap("保存修改");
  await button("编辑").waitFor();
  await page.reload();
  await reveal(page);
  await tap("消耗", /通勤卡/, "编辑");
  const [[edited]] = await read();
  assert.deepEqual(edited, {
    ...created,
    name: "通勤卡",
    ownerId: "partner",
    categoryId: category[0],
  });
  await fill("额度池名称", "未保存");
  await tap("删除空池");
  const dialog = page.getByRole("dialog");
  assert.equal(await dialog.getAttribute("aria-label"), "删除额度池");
  assert.match(await dialog.innerText(), /通勤卡/);
  await tap("保留额度池");
  assert.equal(await name.inputValue(), "未保存");
  await tap("删除空池");
  await background(page);
  await page.keyboard.press("Escape");
  assert.equal(await name.inputValue(), "未保存");
  assert.deepEqual(await read(), [[edited], [], []]);
  await tap("返回", "记一笔充值");
  await fill("充值金额 · CNY", "12");
  await tap("返回", "记一笔充值");
  assert.equal(await page.getByLabel("充值金额 · CNY").inputValue(), "12");
  await tap("返回");
  await check("10");
  await tap("返回", "校准当前余额");
  assert.equal(await page.getByLabel("当前余额 · CNY").inputValue(), "10");
  await tap("清空草稿");
  assert.equal(await page.getByLabel("当前余额 · CNY").inputValue(), "");
  await fill("当前余额 · CNY", "0");
  await tap("保存盘点", "编辑");
  async function protectedPool() {
    assert.equal(await button("删除空池").count(), 0);
    await page.getByText(/逐笔撤销/).waitFor();
    await tap("返回");
  }
  await protectedPool();
  await tap(/盘点.*0\.00/, "撤销这笔记录");
  assert.match(await dialog.innerText(), /通勤卡.*[\s\S]*现金.*钱包/);
  await tap("保留盘点");
  assert.equal((await read())[0][0].checkpoints.length, 1);
  await tap("撤销这笔记录", "撤销盘点");
  await button("编辑").waitFor();
  assert.deepEqual(await read(), [[edited], [], []]);
  await tap("编辑", "删除空池");
  await twice("删除额度池");
  await button("新增记录").waitFor();
  await page.reload();
  await reveal(page);
  assert.deepEqual(await read(), [[], [], []]);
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
  await tap("编辑");
  await protectedPool();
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
  await tap(/充值.*20\.00.*远山/);
  await fill("充值金额 · USD", "30");
  await tap(/付款账户/, "不关联", "撤销这笔记录");
  assert.match(await dialog.innerText(), /远山.*开发.*\$20.00/);
  await tap("保留充值");
  assert.equal(await page.getByLabel("充值金额 · USD").inputValue(), "30");
  assert.equal((await read())[2][0].balanceCents, 6000);
  await tap("撤销这笔记录", "撤销充值");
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
  const funded = await read();
  await tap(/盘点.*50\.00/);
  await fill("当前余额 · USD", "52");
  await tap("保存盘点");
  await summary("剩余 $72.00");
  await tap(/盘点.*52\.00/, "撤销这笔记录", "撤销盘点");
  await button("编辑").waitFor();
  const [remaining, ...cash] = await read();
  assert.deepEqual(cash, funded.slice(1));
  const current = remaining.find((p) => p.id === api.id);
  assert.deepEqual(current.topUps, api.topUps);
  assert.deepEqual(
    current.checkpoints,
    api.checkpoints.filter((r) => r.balance !== 5000),
  );
  await tap("撤销");
  await summary("剩余 $72.00");
  await tap(/盘点.*52\.00/);
  await fill("当前余额 · USD", "50");
  await tap("保存盘点");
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
  await tap("本地备份");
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
