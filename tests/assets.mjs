import { reveal, pickAcrossBackground } from "./reveal.mjs";
import { reviewShares } from "./positionReview.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { close, installMarketBridge } from "./marketBridge.mjs";
const ago = (n) => {
  const date = new Date();
  date.setDate(date.getDate() - n);
  return date.toLocaleDateString("sv-SE");
};
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  await reviewShares(browser, server.resolvedUrls.local[0]);
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
      reducedMotion: width === 320 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(4400);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const click = (name) => button(name).click();
    const field = (name, v) => page.getByLabel(name, { exact: true }).fill(v);
    const toggle = page.getByRole("switch", {
      name: "启用投资持仓与净资产视图",
    });

    const amount = (value) =>
      page.waitForFunction(
        (v) =>
          document.querySelector(".worthAmount .sr-only")?.textContent === v,
        value,
      );
    const shot = async (name) => {
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (name !== "review")
        await page.locator(".fxPortal").waitFor({ state: "detached" });
      assert.equal(
        await page.locator("html").getAttribute("data-theme"),
        name === "light" ? "light" : "dark",
      );
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(550);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
        });
      }
    };
    try {
      await installMarketBridge(page);
      await page.goto(server.resolvedUrls.local[0]);
      await reveal(page);
      await click("统计");
      await click("净资产视角");
      assert.equal(await button("统计筛选").count(), 0);
      await page.evaluate(
        async (dates) => {
          const db = await new Promise((resolve) => {
            const open = indexedDB.open("WorthIt");
            open.onsuccess = () => resolve(open.result);
          });
          const tx = db.transaction("netWorthSnapshots", "readwrite");
          for (const [day, n] of [
            [17, 7200],
            [18, 8100],
            [20, 11600],
            [21, 8700],
            [22, 9500],
            [23, 18000],
            [24, 15700],
          ]) {
            tx.objectStore("netWorthSnapshots").put({
              date: dates[25 - day],
              baseCurrency: "CNY",
              cashFlowNetCents: n,
              durableMarketCents: 0,
              holdingsMarketCents: 0,
              totalNetWorthCents: n,
            });
          }
          await new Promise((resolve) => (tx.oncomplete = resolve));
          db.close();
        },
        Array.from({ length: 9 }, (_, i) => ago(i)),
      );
      await click("手动添加");
      await field("代码", "600001");
      await field("名称", "合成甲");
      await field("份额", "10");
      await field("平均成本单价 · 每股 / 每份", "10");
      await field("收盘价 · 选填", "10");
      await field("交易日", close);
      await button("保存持仓").evaluate((el) => {
        el.click();
        el.click();
      });
      await amount("¥100.00");
      await click("前一天");
      await page
        .locator(".assetReading")
        .filter({ hasText: ago(1) })
        .waitFor();
      await click("刷新收盘价");
      await button("确认用公开价").waitFor();
      await amount("¥100.00");
      await click("确认用公开价");
      await amount("¥110.00");
      assert.match(
        await page.locator(".assetReading").innerText(),
        new RegExp(ago(1)),
      );
      await click("回到最新");
      await page.locator(".position").click();
      await click("手动改收盘价");
      await field("收盘价", "12");
      await field("交易日", close);
      await click("保存收盘价");
      await amount("¥120.00");
      await click("持仓截图识别");
      const png = await page.evaluate(
        () => document.createElement("canvas").toDataURL().split(",")[1],
      );
      await pickAcrossBackground(
        page,
        page.locator(".fxBody input[type=file]"),
        {
          name: "synthetic.png",
          mimeType: "image/png",
          buffer: Buffer.from(png, "base64"),
        },
      );
      await click("发送并识别");
      await page.getByText(/核对 2/).waitFor();
      assert(!(await page.locator(".fxBody").innerText()).includes("12345678"));
      assert.equal(await page.evaluate(() => window.requests), 2);
      const form = page.locator(".fxBody");
      assert.equal(
        await form.getByLabel("份额", { exact: true }).first().inputValue(),
        "100",
      );
      assert.equal(
        await form
          .getByLabel(/平均成本单价/)
          .first()
          .inputValue(),
        "10.00",
      );
      assert.equal(
        await form
          .getByLabel(/平均成本单价/)
          .last()
          .inputValue(),
        "",
      );
      assert.equal(
        await form
          .getByLabel(/收盘价/)
          .first()
          .inputValue(),
        "",
      );
      assert.equal(await page.locator(".position").count(), 1);
      await page.getByRole("checkbox").last().check();
      await page.locator(".sheet").evaluate((el) => (el.scrollTop = 0));
      await shot("review");
      await click("确认保存所选");
      await page.locator(".position").filter({ hasText: "未填成本" }).waitFor();
      assert.equal(await page.locator(".position").count(), 2);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("dark");
      await click("设置");
      await toggle.click();
      await page.reload();
      await reveal(page);
      await click("统计");
      assert.equal(await button("净资产视角").count(), 0);
      await click("设置");
      assert.equal(await toggle.getAttribute("aria-checked"), "false");
      await click("浅色");
      await toggle.click();
      await click("统计");
      await click("净资产视角");
      await amount("¥230.00");
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("light");
      await page
        .locator(".assetPlot")
        .evaluate((el) => el.scrollIntoView({ block: "center" }));
      assert.equal(
        await page
          .locator(".assetPlot")
          .evaluate((el) => getComputedStyle(el).opacity),
        "1",
      );
      assert.equal(
        await page.locator(".assetPlot path[stroke-linejoin]").count(),
        2,
      );
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-curve.png",
        });
      await page.locator(".position").last().scrollIntoViewIfNeeded();
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-positions.png",
        });
      await page.locator(".position").filter({ hasText: "合成丙" }).click();
      await click("删除持仓");
      await click("确认删除");
      await amount("¥120.00");
      await page.evaluate(() => {
        window.incomplete = true;
      });
      await click("持仓截图识别");
      await form.locator("input[type=file]").setInputFiles({
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await click("发送并识别");
      await page.getByText(/核对 2/).waitFor();
      const boxes = form.getByRole("checkbox");
      const inputs = form.getByLabel("份额", { exact: true });
      for (const [i, symbol] of ["600002", "600003"].entries()) {
        assert.equal(
          await form.getByLabel("代码", { exact: true }).nth(i).inputValue(),
          symbol,
        );
        assert.equal(await boxes.nth(i).isChecked(), false);
        assert.equal(await inputs.nth(i).inputValue(), "");
        assert.equal(
          await form
            .getByLabel(/平均成本单价/)
            .nth(i)
            .inputValue(),
          "",
        );
      }
      assert.ok(await button("确认保存所选").isDisabled());
      await boxes.first().check();
      await click("确认保存所选");
      await form
        .getByRole("alert")
        .filter({ hasText: "请输入大于零的份额" })
        .waitFor();
      assert.equal(await page.locator(".position").count(), 1);
      await inputs.first().fill("100");
      await click("确认保存所选");
      await page.locator(".position").filter({ hasText: "600002" }).waitFor();
      assert.equal(await page.locator(".position").count(), 2);
      await click("设置");
      await toggle.click();
      await click("统计");
      assert.equal(
        await button("总账视角").getAttribute("aria-pressed"),
        "true",
      );
      assert.deepEqual(errors, []);
      console.log("assets", width, "pass");
    } catch (e) {
      console.error(
        errors,
        (await page.locator("body").innerText()).slice(-650),
      );
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
