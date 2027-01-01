import { reveal } from "./reveal.mjs";
import { resale } from "./resale.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const s = await preview({ preview: { host: "127.0.0.1", port: 0 } }),
  b = await chromium.launch();
try {
  await resale(b, s.resolvedUrls.local[0]);
  // Currency belongs to the draft, including when an earlier lookup finishes late.
  const fx = await b.newPage({
    viewport: { width: 320, height: 680 },
    reducedMotion: "reduce",
  });
  fx.setDefaultTimeout(5000);
  const tap = (name) =>
    fx.getByRole("button", { name, exact: true }).last().click();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await fx.route("https://api.frankfurter.dev/**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const code = params.get("base");
    if (code === "EUR") return route.abort();
    if (code === "USD") await gate;
    await route.fulfill({
      contentType: "text/csv",
      body:
        "date,base,quote,rate\n" +
        params.get("date") +
        "," +
        code +
        ",CNY," +
        (code === "USD" ? "7" : "0.05"),
    });
  });
  const sent = fx.waitForRequest("**/rates.csv?base=USD*");
  await fx.goto(s.resolvedUrls.local[0]);
  await reveal(fx);
  await fx.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await tap("新增记录");
  await tap("记好物");
  const unit = fx.getByRole("button", { name: /^购入币种 / });
  async function choose(code) {
    await unit.click();
    await fx.locator(".fxOption").filter({ hasText: code }).click();
  }
  const price = fx.locator("input[name=paid]");
  await choose("EUR");
  await fx.getByText(/内置参考/).waitFor();
  await choose("USD");
  await sent;
  assert.ok(
    await fx.getByRole("button", { name: "保存", exact: true }).isDisabled(),
  );
  await choose("JPY");
  await fx.getByText(/1 JPY = 0.05 CNY/).waitFor();
  const finished = fx.waitForResponse("**/rates.csv?base=USD*");
  release();
  await finished;
  await price.fill("123456789.12");
  await fx.locator("input[name=name]").fill("外币样本");
  await tap("保存");
  await fx.getByText(/非负整数日元/).waitFor();
  await price.fill("2000");
  await tap("关闭");
  await fx.locator(".editorHeader").waitFor({ state: "detached" });
  await tap("继续填写");
  await tap("记好物 继续填写");
  assert.equal(await unit.getAttribute("aria-label"), "购入币种 JPY");
  await fx.getByText(/1 JPY = 0.05 CNY/).waitFor();
  await fx.waitForTimeout(200);
  if (process.env.SCREENSHOTS)
    await fx.screenshot({ path: process.env.SCREENSHOTS + "/fx-320.png" });
  await tap("保存");
  await fx.locator(".editorHeader").waitFor({ state: "detached" });
  await fx.reload();
  await reveal(fx);
  assert.equal(await fx.locator(".cardMetric").textContent(), "¥100.00/天");
  assert.equal(
    await fx.locator(".cardExchange").innerText(),
    "JPY 2,000 ≈ ¥100.00",
  );
  await fx.locator(".card").click();
  assert.deepEqual(
    await fx.locator(".costFacts .money .sr-only").allTextContents(),
    ["JPY 2,000", "¥100.00"],
  );
  await fx.getByText(/购入锁定 · 1 JPY = 0.05 CNY/).waitFor();
  await tap("编辑");
  assert.equal(await price.inputValue(), "2000");
  await fx
    .locator(".amountInput")
    .getByText(/1 JPY = 0.05 CNY/)
    .waitFor();
  await fx.close();
  console.log(
    "late USD, JPY validation, draft, reload and locked purchase passed",
  );
  for (const [base, currency] of [
    ["USD", "USD"],
    ["JPY", "JPY"],
    ["CNY", "USD"],
    ["CNY", "JPY"],
  ]) {
    const p = await b.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    p.setDefaultTimeout(4500);
    const click = (name) =>
      p.getByRole("button", { name, exact: true }).last().click();
    await p.goto(s.resolvedUrls.local[0]);
    await reveal(p);
    await click("设置");
    await click("本地备份");
    const download = p.waitForEvent("download");
    await click("导出 JSON");
    const data = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    data.settings.baseCurrency = base;
    data.items = [
      {
        id: "q",
        baseCurrency: base,
        currency,
        fxRateToBase:
          base === currency ? "1" : currency === "JPY" ? "0.048" : "7",
        name: "合成样本",
        categoryId: "other",
        channel: "其他",
        purchaseDate: "2026-01-01",
        purchasePrice: currency === "JPY" ? 20 : 2000,
        itemKind: "durable",
        status: "active",
        ownerId: "self",
        tags: [],
        isReceivedGift: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    data.items.push({
      ...data.items[0],
      id: "batch",
      name: "合成消耗品",
      itemKind: "consumable",
      status: "finished",
      finishedDate: "2026-01-02",
    });
    await p.locator(".preferences input[type=file]").setInputFiles({
      name: "same.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
    await click("确认替换本机数据");
    await p.locator(".sheet").waitFor({ state: "detached" });
    await p.reload();
    await reveal(p);
    await p.locator(".card").first().click();
    await click("更新现价");
    const input = p.getByLabel(/现价 · 清空/);
    if (currency === "JPY") {
      await input.fill("15.50");
      assert.ok(await p.getByRole("button", { name: "保存现价" }).isDisabled());
    }
    await input.fill("15");
    await click("保存现价");
    await p.getByRole("button", { name: "更新现价", exact: true }).waitFor();
    const displayed = currency === "JPY" ? "JPY 15" : "USD 15.00";
    assert.equal(
      await p.locator(".valuePanel dd .money .sr-only").first().innerText(),
      displayed,
    );
    assert.ok(
      (await p.locator(".priceTrend output").innerText()).includes(displayed),
    );
    await click("更新现价");
    assert.equal(await input.inputValue(), currency === "JPY" ? "15" : "15.00");
    await p.reload();
    await reveal(p);
    await click("消耗");
    await click("改价");
    const paid = p.getByLabel("本次实付");
    assert.equal(await paid.inputValue(), currency === "JPY" ? "20" : "20.00");
    if (currency === "JPY") {
      await paid.fill("12.34");
      assert.ok(await p.getByRole("button", { name: "确认复购" }).isDisabled());
    }
    await paid.fill("12");
    await click("确认复购");
    await p.waitForFunction(
      () => document.querySelectorAll(".batchMain").length === 2,
    );
    await p.reload();
    await reveal(p);
    await click("设置");
    await click("本地备份");
    const out = p.waitForEvent("download");
    await click("导出 JSON");
    const items = JSON.parse(
      await readFile(await (await out).path(), "utf8"),
    ).items;
    const row = items.find((r) => r.id === "q");
    const batch = items.find((r) => r.reorderedFrom === "batch");
    assert.equal(batch.currency, currency);
    assert.equal(batch.purchasePrice, currency === "JPY" ? 12 : 1200);
    assert.equal(row.currency, currency);
    assert.equal(row.baseCurrency, base);
    assert.equal(row.priceHistory.at(-1).source, "manual");
    assert.equal(row.priceHistory.at(-1).priceCents, row.currentPrice);
    console.log(
      base,
      currency,
      row.purchasePrice,
      row.currentPrice,
      batch.purchasePrice,
    );
    assert.equal(row.purchasePrice, currency === "JPY" ? 20 : 2000);
    assert.equal(row.currentPrice, currency === "JPY" ? 15 : 1500);
    await p.close();
  }
  // Fixed dates keep the two days in one month across time zones.
  const page = await b.newPage({
    timezoneId: "UTC",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
  });
  await page.clock.setFixedTime(new Date("2026-05-02T12:00:00Z"));
  page.setDefaultTimeout(5000);
  const press = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  const amounts = (selector) =>
    page.locator(selector).locator(".money .sr-only").allTextContents();
  await page.goto(s.resolvedUrls.local[0]);
  await reveal(page);
  await press("设置");
  await press("本地备份");
  const out = page.waitForEvent("download");
  await press("导出 JSON");
  const backup = JSON.parse(await readFile(await (await out).path(), "utf8"));
  backup.settings.baseCurrency = "JPY";
  const usd = {
    id: "usd",
    name: "合成餐费",
    categoryId: "other",
    channel: "其他",
    ownerId: "self",
    tags: [],
    isReceivedGift: false,
    createdAt: 1,
    updatedAt: 1,
    status: "active",
    itemKind: "instant",
    currency: "USD",
    baseCurrency: "JPY",
    fxRateToBase: "150",
    purchasePrice: 200,
    purchaseDate: "2026-05-01",
  };
  backup.items = [
    usd,
    {
      ...usd,
      id: "yen",
      name: "合成交通",
      currency: "JPY",
      fxRateToBase: "1",
      purchasePrice: 20,
      purchaseDate: "2026-05-02",
    },
    { ...usd, id: "batch", name: "合成消耗", itemKind: "consumable" },
  ];
  await page.locator(".preferences input[type=file]").setInputFiles({
    name: "mixed.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await press("确认替换本机数据");
  await page.locator(".sheet").waitFor({ state: "detached" });
  await page.reload();
  await reveal(page);
  await press("账本");
  await page.locator(".journal .entry").first().waitFor();
  assert.deepEqual(await amounts(".journal"), [
    "−JPY 620",
    "JPY 0",
    "JPY 620",
    "−JPY 20",
    "JPY 20",
    "−JPY 600",
    "JPY 300",
    "USD 2.00",
    "JPY 300",
    "USD 2.00",
  ]);
  await press("统计");
  await press("总账视角");
  const categories = page.locator(".ledgerCategories");
  await categories.getByRole("button", { pressed: false }).first().click();
  assert.deepEqual(
    (await amounts(".ledgerCategories")).sort(),
    ["JPY 620", "JPY 20", "USD 2.00", "USD 2.00"].sort(),
  );
  await categories.getByRole("button", { pressed: true }).click();
  // JPY 300 / 30 initial cycle + (JPY 300 + JPY 20) / two days.
  assert.deepEqual(await amounts(".sunrise .display"), ["JPY 170"]);
  const bucket = (name) =>
    page.locator(".startup-row").filter({ hasText: name });
  await bucket("消耗品").click();
  const sources = page.locator(".startup-link");
  assert.match(await sources.innerText(), /首次估算.*JPY 300 ÷ 30 天/);
  assert.match(await sources.innerText(), /\+JPY 10/);
  await press("返回总账");
  await bucket("日常消费").click();
  assert.deepEqual(await sources.locator(".startup-value").allTextContents(), [
    "+JPY 150",
    "+JPY 10",
  ]);
  await sources.filter({ hasText: "合成餐费" }).click();
  assert.deepEqual(await amounts(".purchase-record h2"), ["USD 2.00"]);
  await press("返回");
  await press("返回总账");
  await press("2026-05-01");
  const period = ".living .histogram + div";
  assert.deepEqual(await amounts(period), ["JPY 600", "USD 2.00", "USD 2.00"]);
  await press("按月");
  await press("2026-05");
  const monthly = await amounts(period);
  assert.equal(monthly[0], "JPY 620");
  assert.deepEqual(monthly.slice(1).sort(), ["JPY 20", "USD 2.00", "USD 2.00"]);
  await page.close();
} finally {
  await b.close();
  s.httpServer.close();
}
