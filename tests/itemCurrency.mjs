import { chromium } from "playwright";
import { preview } from "vite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const s = await preview({ preview: { host: "127.0.0.1", port: 0 } }),
  b = await chromium.launch();
try {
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
    await click("设置");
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
    await click("设置");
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
} finally {
  await b.close();
  s.httpServer.close();
}
