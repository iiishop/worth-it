import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 412, height: 860 },
  isMobile: true,
  hasTouch: true,
  timezoneId: "Asia/Shanghai",
  ...(process.env.SCREENSHOTS && {
    recordVideo: {
      dir: process.env.SCREENSHOTS,
      size: { width: 412, height: 860 },
    },
  }),
});
page.setDefaultTimeout(5000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const button = (name) => page.getByRole("button", { name, exact: true }).last();
const tap = async (...names) => {
  for (const name of names) await button(name).tap();
};
const field = (name) => page.getByLabel(name, { exact: true });
const dialog = (name) => page.getByRole("dialog", { name, exact: true });
const shot = async (name) => {
  if (process.env.SCREENSHOTS) {
    await page.waitForTimeout(450);
    await page.screenshot({
      path: process.env.SCREENSHOTS + "/" + name + ".png",
    });
  }
};
const home = async () => {
  await button("卡包与账户").waitFor();
  assert.equal(await button("财务").getAttribute("aria-pressed"), "true");
};
try {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  const now = new Date(Date.now() + 8 * 3600000);
  const due = (offset) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 8))
      .toISOString()
      .slice(0, 10);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".overview").waitFor();
  await shot("home");
  await tap("设置");
  assert.equal(
    await page
      .locator(
        ".preferences .payLink,.preferences .wi-link,.preferences .financeLink,.preferences .fxPanel",
      )
      .count(),
    0,
  );
  await page.getByRole("switch", { name: "启用投资持仓与净资产视图" }).click();
  await shot("settings");
  await tap("物品", "消耗", "新增记录");
  await dialog("新建储值额度池").waitFor();
  await page.keyboard.press("Escape");
  await tap("财务");
  await home();
  await shot("empty");
  await tap("新增记录");
  await dialog("新增记录").waitFor();
  await tap("取消");
  const add = page.locator(".dock .add");
  await add.click({ delay: 700 });
  await dialog("极速记一笔").waitFor();
  await shot("quick");
  await page.keyboard.press("Escape");
  await home();
  await tap("持仓与净资产", "取消");
  await home();
  assert.match(await button("持仓与净资产").innerText(), /投资已关闭/);
  await tap("币种与汇率", "主币种 CNY");
  await page.locator(".fxOption").first().waitFor();
  await page.keyboard.press("Escape");
  await tap("返回财务");
  await home();
  await tap("新增记录", "记好物");
  await page.locator("input[name=name]").fill("合成耳机");
  await page.locator("input[name=paid]").fill("180");
  await tap("保存");
  await home();
  await tap("卡包与账户");
  await field("账户名称").fill("合成工资卡");
  await field("初始余额").fill("2300");
  await tap("保存", "收回卡片", "返回");
  await home();
  await page.locator(".financeCard").getByText("合成工资卡").waitFor();
  await tap("周期账单", "记房租");
  await field("原币金额").fill("1200");
  await field("首扣日").fill(due(1));
  await tap("保存计划", "返回");
  await home();
  assert.equal(
    await page.locator(".financePanel time").getAttribute("datetime"),
    due(1),
  );
  await tap("周期账单", "跳过 " + due(1), "确认跳过");
  await page
    .locator(".chargeTicket")
    .first()
    .getByText(new RegExp(due(2)))
    .first()
    .waitFor();
  await tap("返回");
  await home();
  assert.equal(
    await page.locator(".financePanel time").getAttribute("datetime"),
    due(2),
  );
  await tap("工资与回本");
  await field("税后到手").fill("12000");
  await tap("保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await tap("返回");
  await home();
  await tap("今日回本");
  await dialog("今日回本").waitFor();
  await tap("返回");
  await home();
  await tap("持仓与净资产", "启用投资");
  await page.locator(".worthHero:visible").waitFor();
  await tap("手动添加");
  await page.locator(".fxPortal .fxBody").waitFor();
  await tap("取消", "返回财务");
  await home();
  await page.reload();
  await tap("财务");
  await home();
  await page.locator(".financeCard").getByText("合成工资卡").waitFor();
  assert.equal(
    await page.locator(".financePanel time").getAttribute("datetime"),
    due(2),
  );
  await button("今日回本").waitFor();
  await page.getByRole("progressbar", { name: "今日回本进度" }).waitFor();
  await shot("populated");
  await tap("卡包与账户");
  await page.locator(".wi-face").first().waitFor();
  await tap("返回");
  await home();
  await tap("工资与回本");
  await button("调整工资").waitFor();
  await tap("返回");
  await home();
  await tap("币种与汇率", "返回财务", "持仓与净资产");
  await page.locator(".worthHero:visible").waitFor();
  await tap("返回财务");
  await tap("账本", "支出");
  const scroll = () => page.evaluate(() => scrollY);
  await page.evaluate(() => window.scrollTo(0, 50));
  const ledgerY = await scroll();
  await tap("卡包", "返回");
  assert.equal(await scroll(), ledgerY);
  assert.equal(await button("支出").getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: /今日回本/ }).tap();
  await tap("返回");
  assert.equal(await button("支出").getAttribute("aria-pressed"), "true");
  await tap("统计", "总账视角", "统计筛选", "本年", "应用");
  await button("用本人估算看今日回本").scrollIntoViewIfNeeded();
  const statsY = await scroll();
  await tap("用本人估算看今日回本", "返回");
  assert.equal(await scroll(), statsY);
  assert.equal(await button("总账视角").getAttribute("aria-pressed"), "true");
  await tap("统计筛选");
  assert.equal(await button("本年").getAttribute("aria-pressed"), "true");
  // Direction and type affect the rows, not the monthly summary.
  await page.reload();
  await add.click({ delay: 700 });
  await tap("午餐", "1", "8", "记一笔");
  await button("撤销").waitFor();
  await page.reload();
  const rows = page.locator(".journal .entry");
  const lunch = rows.filter({ hasText: "午餐" });
  await tap("账本");
  await lunch.waitFor();
  await tap("入账");
  await page.getByText("没有匹配的流水").waitFor();
  await shot("income-before");
  await tap("财务", "账本");
  await shot("income-return");
  assert.equal(await button("入账").getAttribute("aria-pressed"), "true");
  assert.equal(await rows.count(), 0);
  await tap(
    "支出",
    "全部类型",
    "即时消费",
    "财务",
    "币种与汇率",
    "返回财务",
    "账本",
  );
  assert.equal(await button("支出").getAttribute("aria-pressed"), "true");
  await button("即时消费").waitFor();
  assert.equal(await rows.count(), 1);
  assert.match(await lunch.innerText(), /18\.00/);
  await shot("expense-return");
  await tap("搜索物品");
  await field("搜索名称、渠道或标签").fill("不存在的午餐");
  await tap("完成", "消耗", "账本");
  assert.equal(await rows.count(), 0);
  await tap("清除筛选", "财务", "账本");
  assert.equal(await button("全部").getAttribute("aria-pressed"), "true");
  await button("全部类型").waitFor();
  await lunch.waitFor();
  await rows.filter({ hasText: "合成耳机" }).waitFor();
  await shot("cleared-return");
  await tap("新增记录", "记好物");
  await page.locator("input[name=name]").fill("上月背包");
  await page.locator("input[name=paid]").fill("80");
  await page.locator("input[name=date]").fill(due(-1));
  await tap("保存");
  await button("选择月份").waitFor();
  const lastMonth = due(-1).slice(0, 7);
  await tap("选择月份", lastMonth, "财务", "账本");
  assert.match(await button("选择月份").innerText(), new RegExp(lastMonth));
  await rows.filter({ hasText: "上月背包" }).waitFor();
  assert.equal(await lunch.count(), 0);
  await shot("month-return");
  assert.deepEqual(errors, []);
  console.log(
    "PASS finance: empty, saved, skipped, reload, FX, investments, ledger/stats return, +, N24, cross-section ledger filters and month",
  );
} finally {
  await page.close();
  await browser.close();
  await server.close();
}
