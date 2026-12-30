import { checkCash } from "./checkCash.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, background } from "./reveal.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  await unpaidRent(320, "撤销入账", { large: true, adjacent: true });
  await unpaidRent(320, "撤销", { large: true, light: true });
  await unpaidRent(390, "撤销", { motion: true });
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
    await tap("物品");
    await tap("财务");
    await tap("周期账单");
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
    await tap("财务");
    await tap("周期账单");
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
    assert((await page.locator("body").ariaSnapshot()).includes("云存储"));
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
    await background(page);
    assert.equal(await page.locator(".earnings").count(), 1);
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

async function unpaidRent(
  width,
  undo,
  {
    large = false,
    light = false,
    motion = false,
    adjacent = false,
    keyboard = undo === "撤销入账",
  },
) {
  const context = await browser.newContext({
    timezoneId: "Asia/Shanghai",
    viewport: {
      width,
      height: { 320: 480, 360: 780, 390: 844, 412: 915 }[width],
    },
    reducedMotion: motion ? "no-preference" : "reduce",
  });
  context.setDefaultTimeout(5000);
  const tap = (page, name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  async function start(day) {
    const page = await context.newPage();
    // Keep performance.now aligned with each new document's animation timeline.
    await page.addInitScript(
      (time) => {
        window.Date = class extends Date {
          static now() {
            return time;
          }
          constructor(...args) {
            super(...(args.length ? args : [time]));
          }
        };
      },
      Date.parse("2027-01-" + day + "T02:00:00Z"),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    return page;
  }
  const page = await start(28);
  const field = (name) => page.getByLabel(name, { exact: true });
  await tap(page, "设置");
  if (light) await tap(page, "浅色");
  await tap(page, "物品");
  await tap(page, "财务");
  await page.locator(".payLink:visible").click();
  await field("税后到手").fill("12000");
  await tap(page, "保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await tap(page, "返回");
  await tap(page, "周期账单");
  await tap(page, "记房租");
  await field("原币金额").fill("3000");
  await field("本人承担（%）").fill("50");
  await field("首扣日").fill(adjacent ? "2026-12-28" : "2027-01-28");
  if (adjacent) await field("补记 2026-12-28").check();
  if (undo === "撤销") await field("到期自动记账").check();
  await tap(page, "保存计划");
  if (undo === "撤销入账") await tap(page, "记这一期");
  if (adjacent)
    await page
      .locator(".ticketHistory .payLine")
      .filter({ hasText: "2027-01-28" })
      .getByRole("button", { name: undo })
      .click();
  else await tap(page, undo);
  const cancel = "取消本期分摊";
  await page.getByText(/已冲正 · 保留分摊/).waitFor();
  const peer = await start(28);
  await tap(peer, "财务");
  await tap(peer, "周期账单");
  await peer.getByText(/已冲正 · 保留分摊/).waitFor();
  if (large)
    await page.addStyleTag({ content: "html{font-size:200%!important}" });
  const shot = async (p, stage) => {
    if (process.env.SCREENSHOTS) {
      await p.waitForFunction(() =>
        [
          ...document.querySelectorAll(
            ".layer:not([inert]) > [role=dialog],.layer:not([inert])",
          ),
        ].every((el) => getComputedStyle(el).opacity === "1"),
      );
      await p.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/" +
          [width, light ? "light" : "dark", large ? 200 : 100, stage].join(
            "-",
          ) +
          ".png",
      });
    }
  };
  await page.getByRole("button", { name: cancel }).scrollIntoViewIfNeeded();
  await shot(page, "paid");
  const trigger = page.getByRole("button", { name: cancel });
  const dialog = page.getByRole("dialog", { name: "确认操作" });
  await trigger.click();
  await page.waitForFunction(() => {
    const sheet = document.querySelector(".waiverConfirm")?.closest(".sheet");
    return (
      sheet &&
      Math.abs(sheet.getBoundingClientRect().bottom - innerHeight) < 0.1 &&
      getComputedStyle(sheet.parentElement).opacity === "1"
    );
  });
  await shot(page, "confirm");
  const buttons = dialog.getByRole("button");
  await buttons.last().waitFor();
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    assert(
      box.y >= 0 && box.y + box.height <= page.viewportSize().height,
      (await button.innerText()) + " outside viewport",
    );
    assert(
      await button.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
    );
  }
  assert.deepEqual(await buttons.allTextContents(), [
    "保留分摊",
    "确认取消分摊",
  ]);
  await page.keyboard.press("Tab");
  assert(await buttons.first().evaluate((b) => b === document.activeElement));
  await page.keyboard.press("Escape");
  await trigger.and(page.locator(":focus")).waitFor();
  await trigger.press("Enter");
  await tap(page, "保留分摊");
  await trigger.and(page.locator(":focus")).waitFor();
  await page.getByText(/已冲正 · 保留分摊/).waitFor();
  await trigger.press("Enter");
  if (keyboard) {
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert(await buttons.last().evaluate((b) => b === document.activeElement));
    await page.keyboard.press("Enter");
  } else await tap(page, "确认取消分摊");
  await page
    .locator(".ticketHistory :focus")
    .filter({ hasText: /2027-01-28.*已取消分摊/ })
    .waitFor();
  for (const p of [page, peer]) {
    await p.getByText(/已冲正 · 已取消分摊/).waitFor();
    assert.equal(await p.getByRole("button", { name: cancel }).count(), 0);
    await p.getByRole("button", { name: "跳过 2027-02-28" }).waitFor();
  }
  await shot(page, "waived");
  if (adjacent) {
    await page.keyboard.press("Tab");
    await page
      .locator(".ticketHistory .payLine")
      .filter({ hasText: "2026-12-28" })
      .locator("button:focus")
      .waitFor();
    await shot(page, "adjacent");
  }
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
