import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium } from "playwright";
import { installMarketBridge, close, preceding } from "./marketBridge.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const failed = [];
try {
  for (const mode of ["auto", "force", "delay"]) {
    const page = await browser.newPage({
      viewport: { width: 320, height: 480 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    await installMarketBridge(page);
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    const toggle = page.getByRole("switch", {
      name: "启用投资持仓与净资产视图",
    });
    await click("统计");
    await click("净资产视角");
    await click("手动添加");
    if (mode !== "delay") await click("美股");
    await page
      .getByLabel("代码", { exact: true })
      .fill(mode === "delay" ? "600001" : "SYNT");
    await page.getByLabel("份额", { exact: true }).fill("10");
    if (mode === "delay") {
      await page.getByLabel("收盘价 · 选填").fill("10");
      await page
        .getByLabel("交易日", { exact: true })
        .fill(preceding(preceding(close)));
      await page.evaluate(
        (date) => (window.tradeDate = date),
        preceding(close),
      );
    }
    await click("保存持仓");
    await page.locator(".position").waitFor();
    if (mode === "auto") {
      await page.reload();
      await reveal(page);
    }
    else await click("刷新收盘价");
    if (mode === "delay") {
      await page
        .locator(".worthAmount .sr-only")
        .filter({ hasText: "¥110.00" })
        .waitFor();
      const message = () => page.locator(".receipts").innerText();
      await page
        .locator(".position")
        .filter({ hasText: preceding(close) })
        .waitFor();
      const receipt = await message();
      console.log("delayed", receipt);
      if (
        /未更新|保留原记录/.test(receipt) ||
        !receipt.includes("待公布") ||
        (await page.getByText("未更新 · 重试").count())
      )
        failed.push("delayed receipt");
      await click("刷新收盘价");
      await page
        .locator(".receipts")
        .filter({ hasText: "暂无新收盘价" })
        .waitFor();
      await page.evaluate(() => (window.offline = true));
      await click("刷新收盘价");
      await page.getByText("未更新 · 重试").waitFor();
    } else {
      await page.waitForFunction(() => window.pending.length === 1);
      await click("设置");
      await toggle.click();
      await page.waitForFunction(async () => {
        const db = await new Promise((resolve) => {
          const r = indexedDB.open("WorthIt");
          r.onsuccess = () => resolve(r.result);
        });
        const r = db.transaction("settings").objectStore("settings").get("app");
        const row = await new Promise(
          (resolve) => (r.onsuccess = () => resolve(r.result)),
        );
        db.close();
        return row.investmentsEnabled === false;
      });
      if (mode === "force") await toggle.click();
      await page.evaluate(() => window.pending.shift()());
      await page.waitForTimeout(200);
      const keys = await page.evaluate(() => window.keys);
      console.log(mode, keys);
      if (keys.includes("usSYNT.OQ")) failed.push(mode);
      if (mode === "auto") await toggle.click();
      await page.waitForFunction(() => window.pending.length === 1);
      await page.evaluate(() => window.pending.shift()());
      await page.waitForFunction(() => window.keys.includes("usSYNT.OQ"));
      if (
        (await page.evaluate(() => window.keys)).join(",") !==
        "usSYNT,usSYNT,usSYNT.OQ"
      )
        failed.push("reopen " + mode);
    }
    await page.close();
  }
  assert.deepEqual(failed, []);
} finally {
  await browser.close();
  await server.close();
}
