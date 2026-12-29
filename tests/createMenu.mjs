import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, pickAcrossBackground } from "./reveal.mjs";
import { installMarketBridge } from "./marketBridge.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  reducedMotion: "reduce",
});
page.setDefaultTimeout(5000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const tap = async (...names) => {
  for (const name of names) await button(name).click();
};
const field = (name) => page.getByLabel(name, { exact: true });
const menu = async () => {
  await page.locator(".dock .add").tap();
  await page.getByRole("dialog", { name: "新增记录" }).waitFor();
};
const twice = (name) =>
  button(name).evaluate((el) => {
    el.click();
    el.click();
  });
const read = (store) =>
  page.evaluate(async (name) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const req = db.transaction(name).objectStore(name).getAll();
    const rows = await new Promise(
      (resolve) => (req.onsuccess = () => resolve(req.result)),
    );
    db.close();
    return rows;
  }, store);
const shot = async (name) => {
  if (!process.env.SCREENSHOTS) return;
  await page.waitForTimeout(550);
  await page.screenshot({
    path: process.env.SCREENSHOTS + "/" + name + ".png",
  });
};
const reload = async () => {
  await page.reload();
  await reveal(page);
};
try {
  await installMarketBridge(page);
  await page.clock.setFixedTime(new Date("2026-04-08T02:00:00Z"));
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  for (const theme of ["dark", "light"]) {
    if (theme === "light") await tap("设置", "浅色", "物品");
    await menu();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await shot("create-" + theme);
    await tap("取消");
  }
  await menu();
  const choices = page
    .getByRole("dialog", { name: "新增记录" })
    .getByRole("button")
    .filter({ hasNotText: "取消" });
  assert.deepEqual(
    await choices.evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label") ?? el.innerText),
    ),
    [
      "极速记一笔",
      "记好物",
      "消耗品",
      "储值额度池",
      "日常收支",
      "房租",
      "会员",
      "自定义",
      "添加持仓",
      "持仓截图识别",
      "添加账户",
    ],
  );
  assert.ok(
    await choices.evaluateAll((els) =>
      els.every((el) => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      }),
    ),
  );
  const quickChoice = page
    .getByRole("dialog", { name: "新增记录" })
    .getByRole("button", { name: "极速记一笔", exact: true });
  await quickChoice.tap();
  await tap("午餐", "1", "8", "收起");
  await menu();
  await tap("房租", "返回");
  await page.locator(".chargeForm").waitFor({ state: "detached" });
  assert.deepEqual(await read("charges"), []);
  await menu();
  await tap("储值额度池");
  await field("额度池名称").waitFor();
  await page.keyboard.press("Escape");
  await menu();
  await tap("添加账户");
  await field("账户名称").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const title = page.locator(".layer:not([inert]) input[name=name]");
  for (const entry of ["记好物", "消耗品", "日常收支"]) {
    await menu();
    await tap(entry);
    assert.equal(await title.inputValue(), "");
    await title.fill("合成" + entry);
    await tap("关闭");
  }
  await menu();
  await shot("drafts");
  await tap("极速记一笔 继续填写");
  assert.equal(await button("清空金额").innerText(), "18");
  await tap("放弃草稿");
  await tap("账本");
  await menu();
  await quickChoice.waitFor();
  assert.deepEqual(await read("items"), []);
  assert.deepEqual(await read("cashFlows"), []);
  await tap("自定义");
  assert.equal(await field("计划名称").inputValue(), "");
  await tap("返回");
  await page.locator(".chargeForm").waitFor({ state: "detached" });
  assert.deepEqual(await read("charges"), []);
  for (const [seed, date, amount] of [
    ["房租", "2026-04-07", "2000"],
    ["会员", "2026-04-12", "20"],
  ]) {
    await menu();
    await tap(seed);
    assert.equal(await field("计划名称").inputValue(), seed);
    await field("原币金额").fill(amount);
    await field("首扣日").fill(date);
    if (seed === "房租") await field("补记 " + date).check();
    await shot("plan-" + seed);
    await twice("保存计划");
    await page.locator(".chargeForm").waitFor({ state: "detached" });
    if (seed === "房租") {
      await page.getByText("已记房租 · 2026-04-07", { exact: true }).waitFor();
    }
  }
  assert.equal((await read("cashFlows")).length, 1);
  assert.equal((await read("charges")).length, 2);
  await tap("设置");
  await page.getByRole("switch", { name: "启用投资持仓与净资产视图" }).click();
  await tap("物品");
  await menu();
  await tap("持仓截图识别", "取消", "取消");
  assert.equal((await read("settings"))[0].investmentsEnabled, false);
  await menu();
  await tap("添加持仓");
  await shot("confirm");
  await twice("启用并继续");
  await field("代码").waitFor();
  assert.equal((await read("settings"))[0].investmentsEnabled, true);
  for (const [key, value] of [
    ["代码", "600001"],
    ["名称", "合成甲"],
    ["份额", "10"],
    ["平均成本单价 · 每股 / 每份", "12"],
  ])
    await field(key).fill(value);
  await twice("保存持仓");
  await page.locator(".fxPortal").waitFor({ state: "detached" });
  assert.equal((await read("holdings")).length, 1);
  await tap("展开通知");
  await page.getByText("已保存 1 项持仓", { exact: true }).waitFor();
  await tap("收起通知");
  await menu();
  await tap("持仓截图识别");
  const png = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await pickAcrossBackground(page, page.locator(".fxBody input[type=file]"), {
    name: "fixture.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await tap("发送并识别");
  await page.getByText(/核对 2/).waitFor();
  await shot("review");
  await tap("取消");
  assert.equal((await read("holdings")).length, 1);
  for (const entry of ["日常收支", "记好物", "消耗品"]) {
    await menu();
    await tap(entry + " 继续填写");
    assert.equal(await title.inputValue(), "合成" + entry);
    await tap("关闭");
  }
  assert.equal((await read("items")).length, 0);
  for (const again of [false, true]) {
    if (again) await reload();
    await tap("财务", "周期账单");
    for (const name of ["房租", "会员"])
      await page.locator(".ticketHead").filter({ hasText: name }).waitFor();
    assert.equal(await page.locator(".ticketHead").count(), 2);
    await tap("返回", "统计", "净资产视角");
    await page.locator(".position").filter({ hasText: "600001" }).waitFor();
    assert.equal(await page.locator(".position").count(), 1);
    assert.equal((await read("cashFlows")).length, 1);
  }
  await tap("物品", "消耗", "新增记录");
  const poolName = page.getByRole("textbox", {
    name: "额度池名称",
    exact: true,
  });
  await poolName.fill("合成书店卡");
  await tap("返回", "财务");
  await menu();
  const resumePool = button("储值额度池 继续填写");
  assert.match(await resumePool.innerText(), /继续填写/);
  await shot("pool-draft");
  await resumePool.tap();
  assert.equal(await poolName.inputValue(), "合成书店卡");
  await tap("清空草稿", "返回");
  assert.deepEqual(await read("pools"), []);
  await menu();
  await tap("储值额度池");
  assert.equal(await poolName.inputValue(), "");
  await poolName.fill("合成地铁卡");
  await tap("返回");
  await menu();
  await resumePool.tap();
  assert.equal(await poolName.inputValue(), "合成地铁卡");
  await tap("创建额度池");
  await button("记一笔充值").waitFor();
  // Reopen while the saved pool detail can still be exiting.
  for (const name of ["返回", "新增记录"])
    await button(name).evaluate((el) => el.click());
  assert.equal(await poolName.inputValue(), "");
  for (const name of ["返回", /合成地铁卡/])
    await button(name).evaluate((el) => el.click());
  await button("记一笔充值").waitFor();
  for (const name of ["返回", "好物", "新增记录", "储值额度池"])
    await button(name).evaluate((el) => el.click());
  assert.equal(await poolName.inputValue(), "");
  for (const name of ["返回", "消耗", /合成地铁卡/])
    await button(name).evaluate((el) => el.click());
  for (const [action, label, value] of [
    ["编辑", "额度池名称", "未保存名称"],
    ["记一笔充值", "充值金额 · CNY", "30"],
    ["校准当前余额", "当前余额 · CNY", "10"],
  ]) {
    await tap(action);
    await page.getByRole("textbox", { name: label, exact: true }).fill(value);
    await tap("返回");
  }
  await tap("返回", "账本");
  await menu();
  await tap("储值额度池");
  assert.equal(await poolName.inputValue(), "");
  assert.deepEqual(
    (await read("pools")).map((p) => p.name),
    ["合成地铁卡"],
  );
  assert.equal((await read("cashFlows")).length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "Create menu, drafts, plans, preferences, positions and vision review passed",
  );
} catch (e) {
  console.error((await page.locator("body").ariaSnapshot()).slice(-900));
  throw e;
} finally {
  await browser.close();
  await server.close();
}
