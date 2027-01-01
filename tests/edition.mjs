import { reveal } from "./reveal.mjs";
import { visual } from "./visual.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [390, 844],
    [320, 480],
    [360, 780],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 412 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const get = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const tap = (name) => get(name).tap();
    const shot = async (name) => {
      await page.waitForTimeout(340);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        name,
      );
      if (process.env.SCREENSHOTS) {
        await mkdir(process.env.SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
        });
      }
    };
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    await tap("新增记录");
    await tap("记好物");
    await shot("create");
    await page.locator(".extra summary").tap();
    const channel = get("购买渠道 · 其他");
    await channel.scrollIntoViewIfNeeded();
    if (width >= 360)
      assert(
        await channel.evaluate(
          (b) =>
            b.getBoundingClientRect().bottom <=
            b.closest(".body").getBoundingClientRect().bottom,
        ),
      );
    await channel.tap();
    await tap("京东");
    await get("购买渠道 · 京东").waitFor();
    const field = (n) => page.locator(".sheet input[name=" + n + "]");
    await field("name").fill("合成相机");
    await field("paid").fill("7703.15");
    await field("current").fill("9243.78");
    await field("date").fill("2025-12-07");
    await page.locator(".selectRow").last().tap();
    await tap("送女朋友");
    await page.getByLabel("自定义标签").fill("纪念");
    await tap("添加");
    await shot("tags");
    const save = get("保存");
    await save.scrollIntoViewIfNeeded();
    const box = await save.boundingBox();
    for (let n = 0; n < 2; n++)
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator(".card:visible").waitFor();
    assert.equal(await page.locator(".card").count(), 1);
    await shot("gift");
    const amounts = page.locator(".overview .money");
    assert.equal(
      await amounts.first().locator(".sr-only").innerText(),
      "¥7,703.15",
    );
    assert.equal(await amounts.count(), 3);
    for (const amount of await amounts.all()) {
      assert(
        await amount.evaluate((el) => {
          const groups = Array.from(
            el.querySelectorAll(".wheelGroup"),
            (group) => group.getBoundingClientRect(),
          );
          return (
            groups.length > 0 &&
            groups.every(
              (box) =>
                Math.abs(box.top - groups[0].top) < 1 &&
                box.right <= el.getBoundingClientRect().right + 1,
            )
          );
        }),
        "single-line total and daily amount at " + width,
      );
    }
    assert.equal(await page.locator(".toast:visible").count(), 1);
    await tap("筛选与排序");
    await tap("送女朋友");
    await tap("应用");
    await tap("统计");
    await tap("统计筛选");
    assert.equal(await get("送女朋友").getAttribute("aria-pressed"), "true");
    await tap("全部含已出退役");
    await tap("全部时间");
    await tap("应用");
    await page.locator(".kpi").getByText("范围日均").waitFor();
    await tap("统计筛选");
    await tap("全部");
    await tap("应用");
    await page.locator(".kpi").getByText("全库日均").waitFor();
    await page.getByText(/热门标签 ·/).click();
    await page.locator(".ownerLine").filter({ hasText: "#纪念" }).click();
    await page.locator(".kpi").getByText("范围日均").waitFor();
    await tap("#纪念 ×");
    await tap("统计筛选");
    await tap("送女朋友");
    await tap("在役物品");
    await tap("应用");
    await page.getByText("2025 年", { exact: true }).first().click();
    await page.waitForTimeout(450);
    await page.waitForFunction(() => {
      const trend = document.querySelector(".trend");
      return (
        trend?.children.length === 12 &&
        trend.lastElementChild.getBoundingClientRect().right <=
          trend.getBoundingClientRect().right + 1
      );
    });
    await page.locator(".valuation").scrollIntoViewIfNeeded();
    await shot("market");
    await page.getByText("保值与溢价榜").click();
    await tap("买最值");
    await page.locator(".valuation .rankRow").click();
    await tap("更新现价");
    await page.getByLabel("现价 · 清空可移除").fill("6162.52");
    await tap("保存现价");
    await page.locator(".detail .value").filter({ hasText: "80%" }).waitFor();
    await page.keyboard.press("Escape");
    await tap("设置");
    await tap("手感与卡面");
    await page.getByRole("switch", { name: "触觉反馈" }).evaluate((el) => {
      el.click();
      el.click();
      el.click();
    });
    await page.getByRole("group", { name: "货币符号" }).evaluate((el) => {
      const b = el.querySelectorAll("button");
      b[1].click();
      b[3].click();
      b[2].click();
    });
    await tap("返回设置");
    await tap("浅色");
    await page.reload();
    await reveal(page);
    await tap("设置");
    await tap("手感与卡面");
    assert.equal(
      await page
        .getByRole("switch", { name: "触觉反馈" })
        .getAttribute("aria-checked"),
      "false",
    );
    assert.equal(await get("€").getAttribute("aria-pressed"), "true");
    assert.equal(
      await page.locator("html").getAttribute("data-theme"),
      "light",
    );
    await shot("light");
    await tap("物品");
    await shot("porcelain");
    await tap("筛选与排序");
    await tap("纪念");
    await tap("应用");
    assert.equal(await page.locator(".card").count(), 1);
    await tap("筛选与排序");
    await tap("我的");
    await tap("应用");
    assert.equal(await page.locator(".card").count(), 0);
    await tap("清除筛选");
    await tap("设置");
    await tap("归属与分类");
    await tap("新增归属");
    await page.getByLabel("归属名称").fill("家人");
    await tap("保存归属");
    await page.getByText("家人", { exact: true }).first().waitFor();
    await page
      .locator(".ownerLine")
      .filter({ hasText: "家人" })
      .getByRole("button", { name: "管理", exact: true })
      .tap();
    await tap("删除归属");
    assert.match(await page.locator(".actions p").innerText(), /没有关联记录/);
    await tap("确认删除");
    await page
      .getByText("家人", { exact: true })
      .first()
      .waitFor({ state: "hidden" });
    await visual(page, width, shot);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      width,
      "save shield, tags, scopes, month, valuation, rapid preferences, owner passed",
    );
  }
  await checkOwnerRemoval(browser, server.resolvedUrls.local[0]);
} finally {
  await browser.close();
  await server.close();
}

async function checkOwnerRemoval(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 412, height: 892 },
    isMobile: true,
    hasTouch: true,
    timezoneId: "Asia/Shanghai",
  });
  const page = await context.newPage();
  context.setDefaultTimeout(5000);
  const tap = async (...names) => {
    for (const name of names)
      await page.getByRole("button", { name, exact: true }).last().tap();
  };
  const field = (name) => page.getByLabel(name, { exact: true }).last();
  const manage = () =>
    page
      .locator(".ownerLine", { hasText: "同行" })
      .getByRole("button", { name: "管理" })
      .tap();
  const warning = () => page.locator(".actions p").innerText();
  await page.clock.setFixedTime(new Date("2026-12-29T05:00Z"));
  await page.goto(url);
  await tap("设置", "归属与分类", "新增归属");
  await field("归属名称").fill("同行");
  await tap("保存归属", "物品", "财务", "周期账单", "记会员");
  await field("计划名称").fill("影音");
  await field("原币金额").fill("25");
  await field("首扣日").fill("2026-12-29");
  const owner = await page
    .locator(".chargeForm select")
    .filter({ hasText: "同行" })
    .selectOption({ label: "同行" });
  await tap("保存计划", "记这一期");
  await page
    .locator(".ticketHistory")
    .getByText(/2026-12-29/)
    .waitFor();
  await tap("返回", "设置", "归属与分类");
  await manage();
  await field("归属名称").fill("未保存");
  await tap("删除归属");
  assert.match(
    await warning(),
    /删除「同行」.*1 项周期计划.*1 笔流水.*「我的」/,
  );
  assert.doesNotMatch(await warning(), /物品|储值池/);
  await tap("取消");
  assert.equal(await field("归属名称").inputValue(), "未保存");
  await tap("删除归属");
  // The confirmation must not silently absorb records created in another tab.
  const other = await context.newPage();
  await other.goto(url);
  for (const name of ["消耗", "新增记录"])
    await other.getByRole("button", { name, exact: true }).tap();
  await other.getByLabel("额度池名称").fill("交通");
  await other
    .locator(".poolActions select")
    .filter({ hasText: "同行" })
    .selectOption(owner);
  await other.getByRole("button", { name: "创建额度池" }).tap();
  await other.getByRole("button", { name: "记一笔充值" }).waitFor();
  await other.close();
  await tap("移入我的并删除");
  await page.getByText(/未删除/).waitFor();
  await page.reload();
  await tap("设置", "归属与分类");
  await manage();
  await tap("删除归属");
  assert.match(await warning(), /1 项周期计划.*1 笔流水.*1 个储值池/);
  await tap("移入我的并删除");
  await page
    .locator(".ownerLine", { hasText: "同行" })
    .waitFor({ state: "detached" });
  await context.close();
}
