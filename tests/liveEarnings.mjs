import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await server.listen();
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport: { width, height },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const date = (stamp) => new Date("2026-" + stamp + "+08:00");
    await page.clock.install({ time: date("04-07T11:59:50") });
    await page.clock.pauseAt(date("04-07T12:00:00"));
    await page.goto(
      server.resolvedUrls.local[0] + "tests/fixtures/earnings.html",
    );
    const hero = page.locator(".earnings");
    const amount = () => page.locator(".earnings-main").textContent();
    const show = (...args) =>
      page.evaluate((args) => window.show(...args), args);
    const set = async (stamp) => {
      await page.clock.setSystemTime(date(stamp));
      await page.clock.runFor(1000);
    };
    await hero.waitFor();
    await page.clock.runFor(1100);
    assert.match(
      await hero.textContent(),
      /午休中.*300.00.*还差 ¥100.00.*14:30.*40%.*还有 3 天.*剩 3 个工作日/,
    );
    const shot = async (name) => {
      await hero.evaluate((el) =>
        Promise.all(
          el
            .getAnimations({ subtree: true })
            .filter((a) => a.effect.getComputedTiming().endTime !== Infinity)
            .map((a) => a.finished),
        ),
      );
      if (process.env.EARNINGS_SHOTS)
        await page.screenshot({
          path: process.env.EARNINGS_SHOTS + "/" + width + "-" + name + ".png",
          fullPage: true,
        });
    };
    assert.doesNotMatch(await hero.textContent(), /按新成本重算/);
    const status = page.getByRole("status");
    await status.evaluate((el) => {
      window.notices = [];
      new MutationObserver(() => {
        if (el.textContent) window.notices.push(el.textContent);
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });
    const notices = () => page.evaluate(() => window.notices);
    await shot("lunch");
    await set("04-07T14:29:57");
    const period = page.getByRole("button", { name: /本月已赚/ });
    await period.focus();
    const before = await amount();
    await page.clock.runFor(1000);
    assert.notEqual(await amount(), before);
    assert.ok(
      await page
        .locator(".earnings-digit")
        .evaluateAll((els) =>
          els.some((el) => el.getAnimations({ subtree: true }).length),
        ),
    );
    await page.clock.runFor(1000);
    assert.equal(await page.locator(".earnings-flash").count(), 1);
    await page.clock.runFor(650);
    assert.match(await hero.textContent(), /14:30 已覆盖/);
    assert.equal(
      await period.evaluate((el) => el === document.activeElement),
      true,
    );
    assert.match(await status.ariaSnapshot(), /14:30 已覆盖今日成本/);
    assert.deepEqual(await notices(), ["14:30 已覆盖今日成本"]);
    await shot("covered");
    await page.getByRole("button", { name: /已覆盖/ }).click();
    assert.match(await hero.textContent(), /还差 ¥20.00.*14:42/);
    assert.match(
      await hero.textContent(),
      /今日开机成本 ¥420\.00.*按新成本重算/,
    );
    assert.equal(await status.textContent(), "");
    await shot("recalc");
    await show(42000, true);
    assert.doesNotMatch(await hero.textContent(), /按新成本重算|已覆盖/);
    assert.doesNotMatch(await hero.ariaSnapshot(), /¥|14:42|400\.00/);
    assert.equal(
      await page.locator(".earnings-land,.earnings-digit").count(),
      0,
    );
    await set("04-07T14:42:00");
    await show(42000);
    assert.equal(await page.locator(".earnings-flash").count(), 0);
    await set("04-07T18:10:00");
    assert.match(await hero.textContent(), /已下班.*750.00/);
    await set("10-01T10:00:00");
    assert.match(await hero.textContent(), /法定假日休息中.*¥0.00/);
    assert.equal(
      await hero
        .locator(".earnings-dot")
        .evaluate((dot) => dot.getAnimations().length),
      0,
    );
    await set("10-10T10:00:00");
    assert.match(await hero.textContent(), /调休补班 · 工作中/);
    const visibility = async (hidden) => {
      await page.evaluate((hidden) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: hidden,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    };
    await set("10-10T10:00:01");
    await visibility(true);
    await page.clock.runFor(1000);
    assert.doesNotMatch(await hero.ariaSnapshot(), /¥/);
    await set("10-10T16:00:00");
    await visibility(false);
    await page.clock.runFor(200);
    assert.match(await hero.textContent(), /已覆盖/);
    assert.equal(await page.locator(".earnings-flash").count(), 0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.runFor(1000);
    assert.equal(
      await hero.evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
    );
    assert.deepEqual(await notices(), ["14:30 已覆盖今日成本"]);
    await show(40001);
    await set("04-08T14:29:59");
    assert.match(await hero.textContent(), /还差 ¥0\.01预计 14:30:01 回本/);
    assert.doesNotMatch(await hero.textContent(), /按新成本重算/);
    await shot("seconds");
    await page.clock.runFor(1000);
    assert.match(
      await page.locator(".earnings-result").textContent(),
      /14:30:01 已覆盖今日成本/,
    );
    assert.equal(await page.locator(".earnings-flash").count(), 0);
    assert.match(await status.ariaSnapshot(), /14:30:01 已覆盖今日成本/);
    await page.clock.runFor(2000);
    assert.deepEqual(await notices(), [
      "14:30 已覆盖今日成本",
      "14:30:01 已覆盖今日成本",
    ]);
    await set("10-10T16:00:00");
    await show(null);
    assert.match(await hero.textContent(), /待补全/);
    await show(0);
    assert.match(await hero.textContent(), /无需回本/);
    await show(null, true, true);
    await page.getByRole("button", { name: "开始设置" }).click();
    await page.evaluate(
      () => (document.documentElement.dataset.theme = "light"),
    );
    await shot("makeup");
    for (const theme of ["dark", "light"])
      for (const size of [100, 200]) {
        await page.evaluate(
          ([theme, size]) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.style.fontSize = size + "%";
          },
          [theme, size],
        );
        await show(9876543210, false, false, 1234567890123);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, height, "passed");
  }
} finally {
  await browser.close();
  await server.close();
}
