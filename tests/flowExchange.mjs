import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const directions = ["living", "income", "non_living_outflow"];
async function roundTrip(quick, target) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const click = (name) => button(name).click();
  const paid = page.locator("input[name=paid]");
  const check = async () => {
    assert.equal(
      await page.locator(".fxLine .sr-only").textContent(),
      "¥90.00",
    );
    assert.match(
      await page.locator(".fxLine").innerText(),
      /1 USD = 7\.20 CNY/,
    );
    assert.equal(
      quick ? await button("清空金额").textContent() : await paid.inputValue(),
      "12.50",
    );
  };
  try {
    await page.route("https://api.frankfurter.dev/**", (route) =>
      route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    if (quick) {
      await click("账本");
      await click("极速记一笔");
      await click("午餐");
    } else {
      await click("记一物");
      await click("即时消费");
      await page.locator("input[name=name]").fill("合成午餐");
    }
    await click(quick ? "记账币种 CNY" : "购入币种 CNY");
    await page.locator(".fxOption").filter({ hasText: "USD" }).click();
    if (quick) for (const key of "12.50") await click(key);
    else await paid.fill("12.50");
    await click("微调汇率");
    await page.locator(".fxBody input").fill("7.20");
    await click("应用本笔");
    await page.locator(".fxBody").waitFor({ state: "detached" });
    await check();
    for (const index of [1, 2, 0, target]) {
      await page.locator(".directions button").nth(index).click();
      await check();
    }
    if (quick)
      assert.equal(
        await page.locator(".quickReview .wheelGroup").first().textContent(),
        (target === 1 ? "+" : "−") + "USD 12.50",
      );
    if (process.env.SCREENSHOTS) {
      await page.locator(".fxLine").scrollIntoViewIfNeeded();
      await page.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/360-" +
          (quick ? "quick" : "full") +
          "-" +
          directions[target] +
          ".png",
      });
    }
    await button(["记一笔", "记入账", "记非消费出账"][target]).evaluate(
      (el) => {
        el.click();
        el.click();
      },
    );
    await button("撤销").waitFor();
    await page.reload();
    await reveal(page);
    await click("账本");
    await page.locator(".entry").waitFor();
    assert.equal(await page.locator(".entry").count(), 1);
    assert.deepEqual(
      await page.locator(".flowTotals .sr-only").allTextContents(),
      [
        target === 1 ? "¥90.00" : "−¥90.00",
        target === 1 ? "¥90.00" : "¥0.00",
        target === 0 ? "¥90.00" : "¥0.00",
      ],
    );
    if (target === 2)
      assert.equal(
        await page.locator(".deduction .sr-only").textContent(),
        "¥90.00",
      );
    await click("设置");
    if (target === 1) {
      const redacted = page.waitForEvent("download");
      page.once("dialog", (dialog) => {
        assert.match(dialog.message(), /脱敏备份/);
        return dialog.accept();
      });
      await click("导出 JSON");
      const safe = JSON.parse(
        await readFile(await (await redacted).path(), "utf8"),
      );
      assert.equal(safe.engine.redacted, true);
      assert.deepEqual(safe.cashFlows, []);
      page.once("dialog", (dialog) => {
        assert.match(dialog.message(), /脱敏备份/);
        page.once("dialog", (confirmation) => {
          assert.match(confirmation.message(), /完整明文备份/);
          return confirmation.accept();
        });
        return dialog.dismiss();
      });
    }
    const download = page.waitForEvent("download");
    await click("导出 JSON");
    const { items, cashFlows } = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    assert.deepEqual(
      [items.length, cashFlows.length],
      target === 0 ? [1, 0] : [0, 1],
    );
    const row = items[0] ?? cashFlows[0];
    assert.deepEqual(
      [
        row.currency,
        row.baseCurrency,
        row.fxRateToBase,
        row.purchasePrice ?? row.amountCents,
      ],
      ["USD", "CNY", "7.20", 1250],
    );
    if (target) assert.equal(row.direction, directions[target]);
    else assert.equal(row.itemKind, "instant");
    assert.deepEqual(errors, []);
    console.log(
      quick ? "quick" : "editor",
      directions[target],
      "USD 12.50 x 7.20, single write, totals passed",
    );
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-350));
    throw e;
  } finally {
    await page.close();
  }
}
async function staleFlow() {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  try {
    await context.route("https://api.frankfurter.dev/**", (r) => r.abort());
    const draft = await context.newPage();
    const settings = await context.newPage();
    const click = (page, name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    context.setDefaultTimeout(5000);
    await draft.goto(server.resolvedUrls.local[0]);
    await reveal(draft);
    for (const label of ["账本", "极速记一笔", "入账", "5"])
      await click(draft, label);
    await settings.goto(server.resolvedUrls.local[0]);
    await reveal(settings);
    await click(settings, "设置");
    await click(settings, "主币种 CNY");
    await settings.locator(".fxOption").filter({ hasText: "USD" }).click();
    await click(settings, "应用主币种");
    await settings.getByRole("button", { name: "主币种 USD" }).waitFor();
    await click(draft, "记入账");
    await draft.getByText(/记录已改变/).waitFor();
    const download = settings.waitForEvent("download");
    await click(settings, "导出 JSON");
    const data = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    assert.equal(data.settings.baseCurrency, "USD");
    assert.equal(data.items.length + data.cashFlows.length, 0);
    console.log("stale income refused after cross-window base switch");
  } finally {
    await context.close();
  }
}
try {
  await staleFlow();
  for (const quick of [true, false])
    for (const target of directions.keys()) await roundTrip(quick, target);
} finally {
  await browser.close();
  await server.close();
}
