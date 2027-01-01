import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const p = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion:
        width === 360 || width === 320 ? "reduce" : "no-preference",
    });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const button = (name) =>
      p.getByRole("button", { name, exact: true }).last();
    const click = async (name) => button(name).click();
    const input = (name) => p.locator('[name="' + name + '"]');
    const choose = async (name, code) => {
      await click(name);
      await p.locator(".fxOption").filter({ hasText: code }).click();
    };
    const shot = async (name) => {
      await p.waitForTimeout(380);
      if (name !== "settings")
        assert.ok(
          await p
            .locator(
              name === "gallery" ? ".cardPosition" : ".layer,.sheet,.detail",
            )
            .evaluateAll(
              (els) =>
                els.length > 0 &&
                els.every((e) => Number(getComputedStyle(e).opacity) === 1),
            ),
          name,
        );
      assert.deepEqual(
        await p.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              ".sheet,.body,.detail,.settlementFields,.fxPanel,.quick",
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.className),
        ),
        [],
        name,
      );
      if (process.env.SCREENSHOTS)
        await p.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
        });
    };
    let offline = false,
      release;
    const pending = new Promise((resolve) => (release = resolve));
    await p.route("https://api.frankfurter.dev/**", async (route) => {
      if (offline) return route.abort();
      const q = new URL(route.request().url()).searchParams;
      const from = q.get("base"),
        to = q.get("quotes");
      if (from === "USD" && to === "CNY") await pending;
      return route.fulfill({
        body: [
          "date,base,quote,rate",
          [q.get("date"), from, to, from === "JPY" ? "0.048" : "7.30"].join(
            ",",
          ),
        ].join(String.fromCharCode(10)),
      });
    });
    try {
      if (process.env.FX_LARGE)
        await p.addInitScript(() =>
          document.addEventListener(
            "DOMContentLoaded",
            () => (document.documentElement.style.fontSize = "200%"),
          ),
        );
      await p.goto(server.resolvedUrls.local[0]);
      await reveal(p);
      await click("账本");
      await click("极速记一笔");
      await click("午餐");
      await choose("记账币种 CNY", "USD");
      for (const k of "12.50") await click(k);
      await click("微调汇率");
      await p.locator(".fxBody input").fill("7.20");
      await click("应用本笔");
      release();
      await p.locator(".fxLine").filter({ hasText: "7.20" }).waitFor();
      assert.equal(await p.locator(".fxLine .sr-only").innerText(), "¥90.00");
      await shot("quick");
      await click("记一笔");
      await button("撤销").waitFor();
      await p.reload();
      await reveal(p);
      await click("新增记录");
      await click("记好物");
      await input("name").fill("合成耳机");
      await input("date").fill("2026-06-01");
      await p.waitForTimeout(300);
      await choose("购入币种 CNY", "JPY");
      await input("paid").fill("10000");
      await p.locator(".fxLine").filter({ hasText: "0.048" }).waitFor();
      await input("paid").evaluate((el) =>
        el.scrollIntoView({ block: "center" }),
      );
      await shot("purchase");
      await click("保存");
      await p.locator(".card").first().waitFor();
      await p.reload();
      await reveal(p);
      await p.locator(".cardExchange").filter({ hasText: "¥480.00" }).waitFor();
      const card = p.locator(".card").first();
      await card.scrollIntoViewIfNeeded();
      await shot("gallery");
      assert.ok(
        await card.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [".cardExchange", ".cardMetric"].every((selector) => {
            const line = el.querySelector(selector).getBoundingClientRect();
            return (
              line.left >= box.left &&
              line.right <= box.right &&
              line.bottom <= box.bottom
            );
          });
        }),
        "FX and daily amounts fit the card",
      );
      await p.locator(".card").first().click();
      await click("已出闲置");
      await input("end").fill("2026-06-11");
      await choose("回血币种 JPY", "CNY");
      await input("refund").fill("320.50");
      await p
        .locator(".settlement")
        .evaluate((e) => e.scrollIntoView({ block: "center" }));
      const amounts = await p.locator(".comparison .sr-only").allTextContents();
      assert.ok(
        amounts.includes("¥159.50") && amounts.some((s) => s.includes("15.95")),
        String(amounts),
      );
      await p.locator(".comparison").scrollIntoViewIfNeeded();
      await shot("sale");
      await click("确认已出");
      await button("恢复服役中").waitFor();
      await p.reload();
      await reveal(p);
      await click("财务");
      await click("币种与汇率");
      await click("刷新汇率");
      await p.getByText(/汇率已更新/).waitFor();
      await shot("settings");
      for (const [a, b] of [
        ["CNY", "USD"],
        ["USD", "CNY"],
      ]) {
        await choose("主币种 " + a, b);
        await click("应用主币种");
        await button("主币种 " + b).waitFor();
        await p.reload();
        await reveal(p);
        await click("财务");
        await click("币种与汇率");
      }
      offline = true;
      await click("刷新汇率");
      await p.getByText(/暂时无法更新/).waitFor();
      const out = p.waitForEvent("download");
      await click("返回财务");
      await click("设置");
      await click("本地备份");
      await click("导出 JSON");
      const data = JSON.parse(await readFile(await (await out).path(), "utf8"));
      assert.equal(data.settings.baseCurrency, "CNY");
      assert.equal(
        data.items.find((i) => i.currency === "USD").fxRateToBase,
        "7.20",
      );
      assert.equal(
        data.items.find((i) => i.currency === "JPY").fxRateToBase,
        "0.048",
      );
      assert.equal(data.cashFlows.length, 1);
      assert.equal(data.cashFlows[0].amountCents, 32050);
      assert.equal(data.cashFlows[0].currency, "CNY");
      assert.deepEqual(errors, []);
      console.log(width, "passed");
    } catch (e) {
      console.log(errors, (await p.locator("body").innerText()).slice(-550));
      throw e;
    } finally {
      release();
      await p.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
