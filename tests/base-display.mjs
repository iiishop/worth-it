import { reveal } from "./reveal.mjs";
// Empty v5 restores and quick-entry totals in every supported ledger currency.
import { chromium } from "playwright";
import { preview } from "vite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const failures = [];
try {
  for (const base of ["CNY", "JPY", "USD", "EUR", "GBP", "HKD"]) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    const snapshot = async () => {
      const wait = page.waitForEvent("download");
      await click("导出 JSON");
      return JSON.parse(await readFile(await (await wait).path(), "utf8"));
    };
    try {
      await page.goto(server.resolvedUrls.local[0]);
      await reveal(page);
      await click("设置");
      await click("本地备份");
      const data = await snapshot();
      data.settings.baseCurrency = base;
      await page.locator(".preferences input[type=file]").setInputFiles({
        name: "same.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(data)),
      });
      await click("确认替换本机数据");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await page.reload();
      await reveal(page);
      await click("账本");
      for (const key of ["极速记一笔", "午餐", "2", "0", "记一笔"])
        await click(key);
      await page.locator(".journal .entry").waitFor();
      await page.reload();
      await reveal(page);
      await click("账本");
      await page.locator(".journal .entry").waitFor();
      const journal = await page
        .locator(".journal .money .sr-only")
        .allTextContents();
      await click("统计");
      await click("总账视角");
      const daily = await page
        .locator(".living .sunrise .display .money .sr-only")
        .textContent();
      const period = await page
        .getByRole("heading", { name: "本期真实支出" })
        .locator("..")
        .locator(".money .sr-only")
        .textContent();
      await click("设置");
      await click("本地备份");
      const {
        items: [item],
      } = await snapshot();
      const expected =
        base === "CNY" ? "¥20.00" : base === "JPY" ? "JPY 20" : base + " 20.00";
      console.log({ base, stored: item.purchasePrice, journal, daily, period });
      assert.equal(item.currency, base);
      assert.equal(item.purchasePrice, base === "JPY" ? 20 : 2000);
      const zero = expected.replace("20", "0");
      assert.deepEqual(
        [...journal, daily, period],
        [
          "−" + expected,
          zero,
          expected,
          "−" + expected,
          expected,
          expected,
          expected,
        ],
      );
    } catch (e) {
      failures.push(base);
      console.error(base, e.message);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
assert.deepEqual(failures, []);
