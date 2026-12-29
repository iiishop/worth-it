import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];
const page = await browser.newPage({
  viewport: { width: 412, height: 892 },
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
  isMobile: true,
  hasTouch: true,
});
page.setDefaultTimeout(5000);
const field = (name) => page.getByLabel(name, { exact: true });
const button = (name) =>
  page.getByRole("button", { name, exact: typeof name === "string" }).last();
async function tap(...names) {
  for (const name of names) await button(name).click();
}
const plan = () => page.locator("main .payLink:visible").click();
const save = async () => {
  await tap("保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
};
async function shot(name) {
  if (!process.env.SCREENSHOTS) return;
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".detail")).every(
      (el) => getComputedStyle(el).opacity === "1",
    ),
  );
  await page.waitForTimeout(350);
  await page.screenshot({
    path: process.env.SCREENSHOTS + "/" + name + ".png",
  });
}
try {
  // Freeze the business clock only. Motion still needs a real animation timeline on reload.
  await page.addInitScript((time) => {
    const NativeDate = Date;
    window.Date = class extends NativeDate {
      static now() {
        return time;
      }
      constructor(...args) {
        super(...(args.length ? args : [time]));
      }
    };
  }, Date.parse("2026-12-29T05:00:00Z"));
  await page.goto(url);
  await reveal(page);
  await tap("账本", "极速记一笔", "午餐", "1", "8", "记一笔");
  await page.locator(".journal .entry").filter({ hasText: "午餐" }).waitFor();
  const targets = page.locator(".salary-targets");
  const earned = page.locator(".earnings-main .sr-only");
  let previous;
  for (const [net, amount, personal, shared, first, second] of [
    ["9000", "156.52", "138.52", "132.26", "09:20:42", "09:27:54"],
    ["12000", "208.69", "190.69", "184.43", "09:15:32", "09:20:56"],
    ["9000", "156.52", "138.52", "132.26", "09:20:42", "09:27:54"],
  ]) {
    await plan();
    if (previous) await tap("调整工资");
    await field("税后到手").fill(net);
    const comparison = page.locator(".payCompare");
    assert.equal(
      await comparison.locator("strong").innerText(),
      "¥" + net + ".00",
    );
    if (previous) {
      assert((await comparison.innerText()).includes("¥" + previous + ".00"));
      assert((await comparison.innerText()).includes(first));
    }
    assert(
      await button("保存工资方案").evaluate(
        (el) => el.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    previous = net;
    await shot("edit-" + net);
    await save();
    await shot("save-" + net);
    await tap("返回", /^今日回本/);
    await targets.waitFor();
    assert.equal(await earned.textContent(), "¥" + amount);
    const details = await targets.innerText();
    for (const value of [
      "本人今日估算 ¥18.00",
      "含休息日的工作日目标 ¥24.26",
      personal,
      shared,
      first,
      second,
    ])
      assert(details.includes(value), value);
    assert.doesNotMatch(details, /考勤依据/);
    await shot("today-" + net);
    console.log(net, await earned.textContent(), await targets.innerText());
    await tap("分摊休息日 展开");
    assert.match(await targets.innerText(), /18.00 × 31 ÷ 23 ≈ ¥24.26/);
    if (net === "12000") {
      for (const entry of [/本月已赚/, /预计发薪/, /考勤依据/]) {
        await tap(entry);
        await page.locator(".payHero").waitFor();
        await tap("返回");
        await button("分摊休息日 收起").waitFor();
        assert.match(await targets.innerText(), /考勤依据/);
      }
    }
    await shot("basis-" + net);
    await tap("分摊休息日 收起", "返回");
  }

  await plan();
  await tap("调整工资");
  await field("税后到手").fill("7000");
  await tap("返回");
  await page.locator(".payPage").waitFor({ state: "detached" });
  await plan();
  assert.equal(await field("税后到手").inputValue(), "7000");
  await tap("放弃填写", "确认放弃");
  assert.equal(await page.locator(".payHero").innerText(), "¥9000.00");

  for (const [offset, move, day, period] of [
    ["0", "none", "26", "2026-11-21 至 2026-12-20"],
    ["1", "after", "28", "2026-10-21 至 2026-11-20"],
    ["1", "before", "25", "2026-10-21 至 2026-11-20"],
    ["0", "none", "26", "2026-11-21 至 2026-12-20"],
  ]) {
    await tap("调整工资");
    for (const [key, value] of [
      ["考勤截止日", "20"],
      ["发薪月份", offset],
      ["发薪日", "26"],
      ["遇休息日", move],
    ])
      await field(key).selectOption(value);
    await save();
    const expected = period + " · 2026-12-" + day + " 发薪";
    await page.getByText(expected, { exact: true }).waitFor();
    console.log(expected);
  }
  await tap("调整工资", "按税前试算");
  await field("税前月薪").fill("20000");
  await tap("下一步");
  const preview = page.locator(".payCompare strong");
  const initial = await preview.innerText();
  await field("租房").fill("1500");
  const changed = await preview.innerText();
  assert.deepEqual([initial, changed], ["¥17000.00", "¥17300.00"]);
  await field("租房").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot("deduction");
  await tap("下一步");
  await save();
  assert.equal(await page.locator(".payHero").innerText(), changed);
  const months = page.locator(".paySection details").first();
  await months.locator("summary").click();
  const values = await months.getByRole("button").allInnerTexts();
  assert.equal(values.length, 12);
  await tap("上月", "下月");
  await page.reload();
  await tap("账本");
  await plan();
  await months.locator("summary").click();
  assert.deepEqual(await months.getByRole("button").allInnerTexts(), values);
  console.log("租房扣除", initial, changed, values);
  await tap("调整工资", "五险一金与扣除");
  assert.equal(await field("租房").inputValue(), "1500.00");
  await tap("时间与入账");
  for (const [key, value] of [
    ["考勤截止日", "20"],
    ["发薪月份", "0"],
    ["发薪日", "26"],
    ["遇休息日", "none"],
  ])
    assert.equal(await field(key).inputValue(), value);

  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction(["accounts", "pots", "potBalances"], "readwrite");
    tx.objectStore("accounts").add({
      id: "card",
      name: "合成工资卡",
      type: "debit",
      last4: "0312",
      themeToken: "metal",
      order: 0,
      archived: false,
      isDefault: true,
    });
    tx.objectStore("pots").add({
      id: "pot",
      accountId: "card",
      isPrimary: true,
      order: 0,
      name: "主余额",
      interestMode: "none",
      defaultApyBps: 0,
    });
    tx.objectStore("potBalances").add({
      id: "slot",
      potId: "pot",
      currency: "CNY",
      balanceCents: 50000,
      updatedAt: 1,
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = reject;
    });
    db.close();
  });
  const read = () =>
    page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("WorthIt");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(["potBalances", "payRuns", "cashFlows"]);
      const slot = tx.objectStore("potBalances").get("slot");
      const runs = tx.objectStore("payRuns").getAll();
      const flows = tx.objectStore("cashFlows").getAll();
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      return [
        slot.result.balanceCents,
        runs.result.map((run) => run.net),
        flows.result.filter((f) => f.amountCents === 880000).length,
      ];
    });
  await page.reload();
  await tap("账本");
  await plan();
  await tap("调整工资", "直接填到手");
  await field("税后到手").fill("9000");
  await tap(/工资收款账户/, /合成工资卡/);
  await save();
  assert.deepEqual(await read(), [50000, [], 0]);
  await tap(/核对到账/);
  await field("实发金额 · CNY").fill("8800");
  await button("确认实发入账").evaluate((el) => {
    el.click();
    el.click();
  });
  await page.getByText("工资已入账").waitFor();
  await page.reload();
  await tap("账本");
  await plan();
  await page.getByText(/已确认实发/).waitFor();
  assert.equal(await page.locator(".payActual b").innerText(), "¥8800.00");
  assert.equal(await page.locator(".payHero").innerText(), "¥9000.00");
  assert.equal(await button(/核对到账/).count(), 0);
  assert.deepEqual(await read(), [930000, [880000], 1]);
  await shot("actual");
  console.log("confirmed after reload", await read());
} finally {
  await browser.close();
  await server.close();
}
