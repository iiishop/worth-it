import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];
async function scenario(width, height, reducedMotion, run) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: true,
    isMobile: true,
    reducedMotion,
  });
  page.setDefaultTimeout(4000);
  const btn = (name) => page.getByRole("button", { name, exact: true }).last();
  const click = async (...names) => {
    for (const name of names) await btn(name).click();
  };
  const shot = async (label) => {
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-" + label + ".png",
      });
  };
  try {
    await page.route(
      "https://api.frankfurter.dev/**",
      run === reviewForeign ? mockRate : (route) => route.abort(),
    );
    await page.goto(url);
    await reveal(page);
    await run(page, click, btn, shot);
  } finally {
    await page.close();
  }
}
async function reviewUndo(page, click) {
  await click("账本", "极速记一笔", "入账", "1", "记入账");
  await page.locator(".entry").waitFor();
  await click("极速记一笔", "入账", "奖金", "2", "记入账");
  await page.locator(".entry").nth(1).waitFor();
  const reduced = await page.evaluate(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  if (reduced) await click("查看");
  else await page.locator(".toast .grow").click();
  await page.getByText(/已锁定/).waitFor();
  if (reduced) {
    // Stay in the sheet longer than the full 8.5s undo window.
    const seconds = page.locator(".toast > small");
    const remaining = await seconds.textContent();
    await page.waitForTimeout(9000);
    assert.equal(await seconds.textContent(), remaining);
  }
  await click("完成");
  await page.locator(".toast .grow").filter({ hasText: "奖金" }).waitFor();
  await click("撤销");
  await page
    .locator(".entry")
    .filter({ hasText: "奖金" })
    .waitFor({ state: "detached" });
  await page.reload();
  await click("账本");
  await page.locator(".entry").filter({ hasText: "工资" }).waitFor();
  assert.equal(await page.locator(".balance .sr-only").innerText(), "¥1.00");
}
async function reviewDraft(page, click) {
  const field = (name) =>
    page.locator(".sheet:not([inert]) input[name=" + name + "]");
  const warning = page.getByText(/保存流水将放弃/);
  await click("新增记录");
  await click("记好物");
  await field("paid").fill("6");
  await click("更换类型", "入账");
  assert.equal(await warning.count(), 0);
  await click("确认切换");
  await click("更换类型", "支出", "确认切换");
  await page.locator(".extra summary").click();
  await click("已出闲置");
  await field("refund").fill("356");
  await click("更换类型", "即时消费", "确认切换");
  await field("time").fill("11:23");
  await click("更换类型", "入账");
  await warning.waitFor();
  await click("确认切换");
  await click("更换类型", "支出", "确认切换");
  assert.equal(await field("time").inputValue(), "11:23");
  await click("更换类型", "耐用品", "确认切换");
  assert.equal(await field("refund").inputValue(), "356");
}
async function reviewForeign(page, click) {
  await click("新增记录");
  await click("记好物");
  await click("购入币种 CNY");
  await page.locator(".fxOption").filter({ hasText: "USD" }).click();
  await page.getByText(/1 USD = 7.25 CNY/).waitFor();
  await page.locator("input[name=paid]").fill("10");
  await click("更换类型", "入账", "确认切换");
  assert.equal(
    await page
      .getByRole("button", { name: "流水币种 USD" })
      .locator(".fxCode")
      .textContent(),
    "USD",
  );
  await click("记入账", "账本");
  await page.locator(".entry").waitFor();
  await page.reload();
  await click("账本");
  await page.locator(".entry").click();
  await page.getByText(/已锁定 · 1 USD = 7.25 CNY/).waitFor();
  assert.equal(await page.locator(".balance .sr-only").textContent(), "¥72.50");
  console.log("shared USD draft and locked cash flow passed");
}
async function reviewLayout(page, click, btn, shot) {
  const loss = page.locator(".directions button").last();
  await click("账本", "极速记一笔");
  await page.waitForTimeout(500);
  const anchors = () =>
    page
      .locator(".directions,.pad")
      .evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().top)),
      );
  const before = await anchors();
  assert.equal(before.length, 2);
  for (const name of ["入账", null, "支出"]) {
    if (name) await click(name);
    else await loss.click();
    assert.deepEqual(
      await anchors(),
      before,
      "direction and keypad must stay put",
    );
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await loss.click();
  await page.keyboard.type("50");
  async function confirm(name, category, sign) {
    const submit = btn(name);
    await submit.scrollIntoViewIfNeeded();
    const rect = await submit.boundingBox(),
      pad = await page.locator(".pad").boundingBox();
    assert.equal(rect.width, pad.width);
    const summary = page.locator(".quickReview");
    assert.match(await summary.innerText(), new RegExp(category));
    assert.equal(
      await summary.locator(".wheelGroup").first().textContent(),
      sign + "¥50.00",
    );
    assert.ok(
      rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height + 1,
    );
    await shot(sign === "+" ? "gain-submit" : "loss-submit");
  }
  await confirm("记非消费出账", "投资亏损", "−");
  await click("投资收益 ↗");
  await confirm("记入账", "投资收益", "+");
  for (const sign of ["+", "−"]) {
    if (sign === "−") {
      await click("极速记一笔");
      await loss.click();
    } else await click("清空金额");
    await page.keyboard.type("123456.78");
    await click(sign === "+" ? "记入账" : "记非消费出账");
    const check = async (selector) => {
      const groups = page.locator(selector + " .wheelGroup");
      await groups.first().waitFor({ state: "attached" });
      assert.deepEqual(
        await groups.allTextContents(),
        [sign + "¥123,", "456.78"],
        selector,
      );
    };
    await check(".toast .grow");
    // The receipt can arrive before the ledger live query publishes the row.
    await check(".entryAmount");
    await check(".balance");
    await page.waitForTimeout(350);
    await shot(sign === "+" ? "positive" : "negative");
    await click("查看");
    await check(".sheet .display");
    await page.waitForTimeout(350);
    await shot(sign === "+" ? "income-detail" : "loss-detail");
    await click("完成", "撤销");
    await page.locator(".entry").waitFor({ state: "detached" });
  }
}
try {
  for (const mode of ["reduce", "no-preference"])
    await scenario(390, 844, mode, reviewUndo);
  await scenario(390, 844, "reduce", reviewDraft);
  await scenario(360, 780, "reduce", reviewForeign);
  console.log("receipt action + body undo, draft warning passed");
  for (const [w, h] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    await scenario(
      w,
      h,
      w === 320 || w === 390 ? "reduce" : "no-preference",
      reviewLayout,
    );
    console.log(
      w,
      "stable direction, large review, grouped signed amounts passed",
    );
  }
} finally {
  await browser.close();
  await server.close();
}

function mockRate(route) {
  const date = new URL(route.request().url()).searchParams.get("date");
  return route.fulfill({
    contentType: "text/csv",
    body: "date,base,quote,rate\n" + date + ",USD,CNY,7.25",
  });
}
