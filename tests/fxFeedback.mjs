import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height, large] of [
    [360, 780, true],
    [320, 480, true],
    [390, 844, false],
    [412, 915, false],
  ]) {
    const p = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion:
        width === 320 || width === 412 ? "reduce" : "no-preference",
    });
    p.setDefaultTimeout(4000);
    const button = (name) =>
      p.getByRole("button", { name, exact: true }).last();
    const click = async (name) => button(name).click();
    const shot = async (label) => {
      if (process.env.SCREENSHOTS) {
        await p.waitForTimeout(350);
        await p.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + label + ".png",
        });
      }
    };
    let mode = "partial";
    await p.route("https://api.frankfurter.dev/**", (route) => {
      const q = new URL(route.request().url()).searchParams;
      const from = q.get("base"),
        to = q.get("quotes");
      if (mode === "offline" || (mode === "partial" && from === "HKD"))
        return route.abort();
      return route.fulfill({
        body: [
          "date,base,quote,rate",
          [q.get("date"), from, to, to === "USD" ? "0.0066" : "0.048"].join(
            ",",
          ),
        ].join(String.fromCharCode(10)),
      });
    });
    await p.goto(server.resolvedUrls.local[0]);
    await reveal(p);
    await click("财务");
    await click("币种与汇率");
    if (large)
      await p.addStyleTag({ content: "html{font-size:200%!important}" });
    const theme = () =>
      p.evaluate(() => document.documentElement.dataset.theme);
    for (const [state, message] of [
      ["partial", "4 项已更新"],
      ["ok", "汇率已更新"],
      ["offline", "暂时无法更新"],
    ]) {
      mode = state;
      await click("刷新汇率");
      const notice = p.getByRole("status").filter({ hasText: message });
      await notice.waitFor();
      await shot(state);
      const hit = await notice.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
        );
      });
      assert.ok(hit, state + " receipt must intercept touches at " + width);
      await notice.locator("span").first().tap();
      assert.equal(await theme(), "dark");
      if (state === "partial") {
        await notice.getByRole("button", { name: "查看汇率" }).tap();
        await p.getByRole("dialog", { name: "汇率来源" }).waitFor();
        assert.equal(await theme(), "dark");
        await p.keyboard.press("Escape");
      }
    }
    mode = "ok";
    await p.reload();
    await reveal(p);
    await click("新增记录");
    await click("记好物");
    await p.locator("[name=name]").fill("合成");
    await click("购入币种 CNY");
    await p.locator(".fxOption").filter({ hasText: "JPY" }).click();
    await p.locator("[name=paid]").fill("10000");
    await p.locator(".fxLine").filter({ hasText: "0.048" }).waitFor();
    await click("微调汇率");
    await p.locator(".fxBody input").fill("0.048");
    await p.waitForTimeout(400);
    const travel = await button("应用本笔").evaluate(async (button) => {
      const sheet = button.closest(".sheet");
      const start = sheet.getBoundingClientRect().top;
      button.click();
      let distance = 0;
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        if (!sheet.isConnected) break;
        distance = Math.max(
          distance,
          Math.abs(sheet.getBoundingClientRect().top - start),
        );
      }
      return distance;
    });
    console.log(width, "rate exit travel", travel);
    assert.ok(width === 320 || width === 412 ? travel === 0 : travel > 5);
    await p.waitForFunction(() => document.activeElement?.matches(".fxLine"));
    await click("保存");
    await p.locator(".card").first().waitFor();
    await p.reload();
    await reveal(p);
    await click("财务");
    await click("币种与汇率");
    if (large)
      await p.addStyleTag({ content: "html{font-size:200%!important}" });
    for (const [from, to] of [
      ["CNY", "USD"],
      ["USD", "CNY"],
    ]) {
      const base = button("主币种 " + from);
      const choose = async () => {
        await base.click();
        const opts = p.locator(".fxOption");
        await opts.first().waitFor();
        const left = await opts
          .locator("b")
          .evaluateAll((nodes) => nodes.map((n) => n.offsetLeft));
        assert.equal(left.length, 6);
        assert.equal(new Set(left).size, 1);
        await opts.filter({ hasText: to }).click();
        await button("应用主币种").waitFor();
      };
      await choose();
      const groups = p.locator(".fxExample .money");
      assert.deepEqual(
        (await groups.locator(".sr-only").allTextContents()).sort(),
        ["CNY 480.00", "JPY 10,000", "USD 66.00"],
      );
      assert.ok(
        await groups.evaluateAll((nodes) =>
          nodes.every(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              el.querySelector(".wheel").scrollWidth <= el.clientWidth + 1,
          ),
        ),
      );
      await p
        .locator(".fxExample")
        .evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot(from);
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => document.activeElement?.matches(".fxBase"));
      await choose();
      await click("应用主币种");
      await button("主币种 " + to).waitFor();
    }
    await p.close();
    console.log(width, "feedback, theme, focus, currency groups passed");
  }
} finally {
  await browser.close();
  await server.close();
}
