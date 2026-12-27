import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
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
      await page.clock.setFixedTime(new Date("2026-12-25T12:00Z"));
      await page.addInitScript(() => {
        window.androidBridge = {};
        window.requests = 0;
        window.Capacitor = {
          PluginHeaders: [
            "App",
            "OrderScreenshot",
            "Haptics",
            "AppUpdater",
            "CapacitorHttp",
            "WindowTheme",
          ].map((name) => ({
            name,
            methods: [
              "addListener",
              "removeListener",
              "peekScreenshot",
              "recognizeText",
              "notification",
              "impact",
              "getInstalledVersion",
              "get",
              "apply",
            ].map((name) => ({
              name,
              rtype: name === "addListener" ? "callback" : "promise",
            })),
          })),
          nativeCallback() {
            return "1";
          },
          async nativePromise(plugin, method, opts) {
            if (method === "apply") return { light: opts.mode === "light" };
            if (method === "getInstalledVersion")
              return { versionName: "1.3.0", versionCode: 4 };
            if (method === "recognizeText")
              return {
                lines: [
                  "资金账号 12345678",
                  "证券代码 证券名称 持仓数量 成本价",
                  "600002 合成乙 20 5",
                  "600003 合成丙 10 --",
                ].map((text, i) => ({
                  text,
                  box: { x: 0, y: 40 * i, width: 300, height: 20 },
                })),
              };
            if (method === "get" && opts.url.includes("gtimg.cn")) {
              window.requests++;
              const key = opts.url.split("param=")[1].split(",")[0];
              const info = [];
              info[2] = key.slice(2);
              info[82] = "CNY";
              return {
                status: 200,
                url: opts.url,
                headers: {},
                data: JSON.stringify({
                  code: 0,
                  data: {
                    [key]: {
                      qt: { [key]: info },
                      day: [["2026-12-25", "", "11"]],
                    },
                  },
                }),
              };
            }
            return {};
          },
        };
      });
      await page.goto(server.resolvedUrls.local[0]);
      await click("统计");
      await click("净资产视角");
      assert.equal(await button("统计筛选").count(), 0);
      await page.evaluate(async () => {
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
            date: "2026-12-" + day,
            baseCurrency: "CNY",
            cashFlowNetCents: n,
            durableMarketCents: 0,
            holdingsMarketCents: 0,
            totalNetWorthCents: n,
          });
        }
        await new Promise((resolve) => (tx.oncomplete = resolve));
        db.close();
      });
      await click("手动添加");
      await field("代码", "600001");
      await field("名称", "合成甲");
      await field("份额", "10");
      await field("平均成本单价 · 每股 / 每份", "10");
      await field("收盘价 · 选填", "10");
      await field("交易日", "2026-12-25");
      await button("保存持仓").evaluate((el) => {
        el.click();
        el.click();
      });
      await amount("¥100.00");
      await click("前一天");
      await page
        .locator(".assetReading")
        .filter({ hasText: "2026-12-24" })
        .waitFor();
      await click("刷新收盘价");
      await button("确认用公开价").waitFor();
      await amount("¥100.00");
      await click("确认用公开价");
      await amount("¥110.00");
      assert.match(
        await page.locator(".assetReading").innerText(),
        /2026-12-24/,
      );
      await click("回到最新");
      await page.locator(".position").click();
      await click("手动改收盘价");
      await field("收盘价", "12");
      await field("交易日", "2026-12-25");
      await click("保存收盘价");
      await amount("¥120.00");
      await click("截图离线识别");
      const png = await page.evaluate(
        () => document.createElement("canvas").toDataURL().split(",")[1],
      );
      await page
        .locator(".fxBody input[type=file]")
        .setInputFiles({
          name: "synthetic.png",
          mimeType: "image/png",
          buffer: Buffer.from(png, "base64"),
        });
      await page.getByText(/核对 2/).waitFor();
      assert(!(await page.locator(".fxBody").innerText()).includes("12345678"));
      assert.equal(await page.evaluate(() => window.requests), 2);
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
