import { checkCash } from "./checkCash.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, background } from "./reveal.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  await unpaidRent(320, "撤销入账");
  await unpaidRent(390, "撤销");
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    if (process.env.WIDTH && width !== Number(process.env.WIDTH)) continue;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 390 ? "no-preference" : "reduce",
    });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.clock.setFixedTime(new Date("2026-04-08T02:00:00Z"));
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    const tap = async (name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    const field = (name) => page.getByLabel(name, { exact: true });
    await tap("设置");
    if (width === 412) await tap("浅色");
    await tap("周期扣费");
    await tap("记房租");
    await field("原币金额").fill("3000");
    await field("首扣日").fill("2026-04-08");
    await field("本人承担（%）").fill("50");
    await field("到期自动记账").check();
    await tap("保存计划");
    const ticket = page.locator(".chargeTicket").first();
    await ticket.getByText("2026-05-08", { exact: false }).first().waitFor();
    await page.getByText("已记房租", { exact: false }).first().waitFor();
    await tap("撤销");
    await page
      .getByText(/已冲正/)
      .first()
      .waitFor();
    await page.reload();
    await reveal(page);
    await tap("设置");
    await tap("周期扣费");
    await page
      .getByText(/已冲正/)
      .first()
      .waitFor();
    await tap("跳过 2026-05-08");
    await tap("确认跳过");
    await ticket
      .getByText(/2026-06-08/)
      .first()
      .waitFor();
    await tap("撤销");
    await ticket
      .getByText(/2026-05-08/)
      .first()
      .waitFor();
    await tap("新增");
    await field("计划名称").fill("云存储");
    await field("原币金额").fill("20");
    await field("首扣日").fill("2026-04-10");
    await tap("保存计划");
    await ticket
      .getByText(/云存储/)
      .first()
      .waitFor();
    assert(
      await page
        .locator(".detail")
        .last()
        .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".detail")].every(
        (e) => getComputedStyle(e).opacity === "1",
      ),
    );
    await page.waitForFunction(() => {
      const card = document.querySelector(".chargeTicket");
      const stub = document.querySelector(".ticketStub button");
      return (
        card &&
        stub &&
        document.querySelectorAll(".ticketHead").length === 2 &&
        stub.getBoundingClientRect().top >=
          card.getBoundingClientRect().bottom &&
        getComputedStyle(card.querySelector(":scope > div")).opacity === "1"
      );
    });
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-tickets.png",
      });
    await background(page);
    assert(!(await page.locator("body").ariaSnapshot()).includes("云存储"));
    await reveal(page);
    await tap("返回");
    await tap("物品");
    await tap("账本");
    await page.getByRole("button", { name: /云存储.*2 天后/ }).click();
    await ticket
      .getByText(/云存储/)
      .first()
      .waitFor();
    const toggle = page.getByRole("switch", { name: "启用计划" });
    await toggle.click();
    await tap("确认");
    await ticket.getByText("已暂停").waitFor();
    await toggle.click();
    await tap("确认");
    await ticket.getByText("2 天后").waitFor();
    await tap("返回");
    await page.locator(".payLink:visible").click();
    await field("税后到手").fill("12000");
    await tap("保存工资方案");
    await page.getByText("工资方案已保存").waitFor();
    await tap("返回");
    const today = page.getByRole("button", { name: /今日回本/ });
    await today.click();
    await page.locator(".earnings-main").waitFor();
    assert.match(await page.locator(".earnings-result").innerText(), /50\.00/);
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".earnings").closest(".detail"))
          .opacity === "1",
    );
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-earnings.png",
      });
    await tap("隐藏薪资");
    assert.equal(await page.locator(".earnings").count(), 0);
    await reveal(page);
    await tap("返回");
    await today.click();
    await tap("周期扣费");
    await tap("新增");
    await field("计划名称").fill("影音");
    await page.getByRole("combobox", { name: "币种" }).selectOption("USD");
    await field("原币金额").fill("20");
    await field("本人承担（%）").fill("50");
    await field("首扣日").fill("2026-04-08");
    await tap("保存计划");
    await page.getByLabel(/手动汇率/).fill("7.2");
    await tap("记这一期");
    await page
      .getByText(/已记影音/)
      .first()
      .waitFor();
    await tap("返回");
    assert.match(await page.locator(".earnings-result").innerText(), /52\.40/);
    await tap("返回");
    await page.getByRole("button", { name: /云存储.*2 天后/ }).click();
    await tap("编辑计划");
    await field("到期自动记账").check();
    await tap("保存计划");
    await page.locator(".chargeForm").waitFor({ state: "detached" });
    await page.clock.setFixedTime(new Date("2026-04-10T02:00:00Z"));
    await page.reload();
    await reveal(page);
    await page
      .getByText(/已记云存储/)
      .first()
      .waitFor();
    await tap("撤销");
    await page.locator(".islands").waitFor({ state: "detached" });
    await page.reload();
    await reveal(page);
    await tap("账本");
    await page.getByText(/冲正 · 云存储/).waitFor();
    assert.equal(await page.locator(".islands").count(), 0);
    await tap("统计");
    await tap("总账视角");
    const living = page.locator(".living");
    await checkCash(page, "¥72.00");
    await tap("2026-04-10");
    await living.getByText(/冲正 · 云存储/).waitFor();
    await tap("2026-04-08");
    await living.getByText(/影音/).first().waitFor();
    assert.match(await living.locator(".sunrise").innerText(), /53\.07/);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "subscriptions passed");
  }
} finally {
  await browser.close();
  await server.close();
}

async function unpaidRent(width, undo) {
  const context = await browser.newContext({
    timezoneId: "Asia/Shanghai",
    viewport: { width, height: width === 320 ? 480 : 844 },
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(5000);
  const tap = (page, name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  async function start(day) {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2027-01-" + day + "T02:00:00Z"));
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    return page;
  }
  const page = await start(28);
  const field = (name) => page.getByLabel(name, { exact: true });
  await tap(page, "设置");
  await page.locator(".payLink:visible").click();
  await field("税后到手").fill("12000");
  await tap(page, "保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await tap(page, "返回");
  await tap(page, "周期扣费");
  await tap(page, "记房租");
  await field("原币金额").fill("3000");
  await field("本人承担（%）").fill("50");
  await field("首扣日").fill("2027-01-28");
  if (undo === "撤销") await field("到期自动记账").check();
  await tap(page, "保存计划");
  if (undo === "撤销入账") await tap(page, "记这一期");
  await tap(page, undo);
  const cancel = "取消本期分摊";
  await page.getByText(/已冲正 · 保留分摊/).waitFor();
  const peer = await start(28);
  await tap(peer, "设置");
  await tap(peer, "周期扣费");
  await peer.getByText(/已冲正 · 保留分摊/).waitFor();
  const shot = async (p, stage) => {
    if (process.env.SCREENSHOTS) {
      await p.waitForFunction(() =>
        [...document.querySelectorAll(".detail,.layer")].every(
          (el) => getComputedStyle(el).opacity === "1",
        ),
      );
      await p.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-" + stage + ".png",
      });
    }
  };
  await page.getByRole("button", { name: cancel }).scrollIntoViewIfNeeded();
  await shot(page, "paid");
  await tap(page, cancel);
  await shot(page, "confirm");
  await tap(page, "取消");
  await tap(page, cancel);
  await tap(page, "确认取消分摊");
  for (const p of [page, peer]) {
    await p.getByText(/已冲正 · 已取消分摊/).waitFor();
    assert.equal(await p.getByRole("button", { name: cancel }).count(), 0);
    await p.getByRole("button", { name: "跳过 2027-02-28" }).waitFor();
  }
  await shot(page, "waived");
  await page.close();
  await peer.close();
  const tomorrow = await start(29);
  await tap(tomorrow, "账本");
  await tomorrow.getByRole("button", { name: /今日回本/ }).click();
  await tomorrow.locator(".earnings").getByText("今天无需回本").waitFor();
  await tomorrow.locator(".earnings").scrollIntoViewIfNeeded();
  await shot(tomorrow, "tomorrow");
  await context.close();
  console.log(width, undo, "unpaid period passed");
}
