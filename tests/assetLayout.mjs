import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
import { seedGallery } from "./seedGallery.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const evidence = process.env.LAYOUT_EVIDENCE;
const failures = [];
try {
  for (const [width, height] of [
    [390, 844],
    [320, 480],
    [360, 780],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      recordVideo:
        evidence && width === 390
          ? { dir: evidence, size: { width, height } }
          : undefined,
    });
    page.setDefaultTimeout(4000);
    await page.route(/^https:/, (route) => route.abort());
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    await page.locator(".dock").waitFor();
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    if (width === 390) {
      for (const mode of ["no-preference", "reduce"]) {
        await page.emulateMedia({ reducedMotion: mode });
        await seedGallery(page);
        const frames = await page.evaluate(async () => {
          const grid = document.querySelector(".gridlist");
          document.documentElement.style.fontSize = "200%";
          const start = performance.now(),
            out = [];
          do {
            await new Promise(requestAnimationFrame);
            if (!grid.hasAttribute("data-single")) continue;
            const cards = Array.from(grid.querySelectorAll(".card"), (e) =>
              e.getBoundingClientRect(),
            );
            const overlap = cards.some(
              (c, i) => i && cards[i - 1].bottom > c.top + 1,
            );
            const off = Array.from(grid.querySelectorAll(".cardMetric"), (e) =>
              e.getBoundingClientRect(),
            ).some(
              (c) =>
                c.right > document.documentElement.clientWidth + 1 ||
                c.left < -1,
            );
            out.push({
              width: document.documentElement.scrollWidth,
              overlap,
              off,
            });
          } while (performance.now() - start < 800);
          return out;
        });
        assert(frames.length);
        console.log(
          mode,
          "frames",
          frames.length,
          "peak width",
          Math.max(...frames.map((f) => f.width)),
        );
        if (frames.some((f) => f.width > width + 1 || f.overlap || f.off))
          failures.push("gallery " + mode);
      }
    }
    const latest = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("WorthIt");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction(
        ["items", "holdings", "netWorthSnapshots"],
        "readwrite",
      );
      tx.objectStore("items").clear();
      tx.objectStore("holdings").put({
        id: "fixture",
        name: "合成持仓",
        market: "CN_A",
        symbol: "600001",
        currency: "CNY",
        shares: "10",
        updatedAt: 1,
      });
      const snapshots = tx.objectStore("netWorthSnapshots");
      snapshots.clear();
      const day = new Date();
      day.setHours(12, 0, 0, 0);
      const dates = [];
      for (let i = 1; i <= 7; i++) {
        day.setDate(day.getDate() - 1);
        const date = day.toLocaleDateString("sv-SE");
        dates.push(date);
        snapshots.put({
          date,
          baseCurrency: "CNY",
          cashFlowNetCents: i * 100,
          durableMarketCents: 0,
          holdingsMarketCents: 0,
          totalNetWorthCents: i * 100,
        });
      }
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      return dates[0];
    });
    await page.reload();
    await reveal(page);
    await click("统计");
    await click("净资产视角");
    await page.locator(".worthAmount").filter({ hasText: "待补价" }).waitFor();
    if (!(await page.locator(".assetPlot").count())) {
      failures.push("missing history " + width);
      await page.close();
      continue;
    } else {
      assert.match(
        await page.locator(".worthChart").innerText(),
        new RegExp("最新快照日.*" + latest),
      );
      await click("查看每日明细");
      assert.equal(await page.locator(".sheet .assetReading").count(), 7);
      await click("取消");
      await page.locator(".sheet").waitFor({ state: "detached" });
    }
    for (const theme of ["dark", "light"]) {
      if (theme === "light") {
        await page.evaluate(
          () => (document.documentElement.style.fontSize = "100%"),
        );
        await click("设置");
        await click("浅色");
        await click("统计");
        await page.locator('html[data-theme="light"]').waitFor();
      }
      for (const scale of [100, 200]) {
        await page.evaluate(
          (scale) => (document.documentElement.style.fontSize = scale + "%"),
          scale,
        );
        const stamp = page.locator(".worthChart time");
        assert.equal(await stamp.innerText(), latest);
        assert.equal(
          await stamp.evaluate((el) => el.getClientRects().length),
          1,
        );
        const plot = page.locator(".assetPlot");
        await plot.evaluate((el) => el.scrollIntoView({ block: "center" }));
        const box = await plot.boundingBox();
        for (const side of [1, box.width - 1]) {
          await plot.click({ position: { x: side, y: 70 } });
          const date = await page.locator(".assetReading b").innerText();
          assert.equal(
            date,
            side === 1
              ? new Date(Date.parse(latest) - 6 * 86400000)
                  .toISOString()
                  .slice(0, 10)
              : latest,
          );
          const result = await page.evaluate(() => {
            const bubble = document.querySelector(".assetBubble");
            const outer = document
              .querySelector(".assetReveal")
              .getBoundingClientRect();
            const rect = bubble?.getBoundingClientRect();
            const prev = document
              .querySelector('[aria-label="前一天"]')
              .getBoundingClientRect();
            const next = document
              .querySelector('[aria-label="后一天"]')
              .getBoundingClientRect();
            return {
              clipped:
                !!rect &&
                rect.width > 0 &&
                (rect.left < outer.left - 1 || rect.right > outer.right + 1),
              wrap: Math.abs(prev.y - next.y) > 1,
            };
          });
          if (result.clipped || result.wrap)
            failures.push([width, theme, scale, result]);
          if (evidence && width === 320 && scale === 200) {
            await page
              .locator(".assetReading")
              .evaluate((el) => el.scrollIntoView({ block: "end" }));
            await page.locator(".worthChart").screenshot({
              path: evidence + "/" + theme + "-" + side + ".png",
            });
          }
        }
      }
    }
    await page.evaluate(
      () => (document.documentElement.style.fontSize = "100%"),
    );
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await click("7 天");
    const animations = () =>
      page
        .locator(".assetReveal")
        .evaluate((e) => [
          getComputedStyle(e, "::after").animationDuration,
          getComputedStyle(e.querySelector("svg")).animationDuration,
        ]);
    const times = await animations();
    if (times[0] !== "0s" || times[1] !== "0.16s")
      failures.push(["range", times]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await click("全部");
    assert.deepEqual(await animations(), ["0s", "0s"]);
    await page.locator(".position").click();
    await click("手动改收盘价");
    await page.getByLabel("收盘价", { exact: true }).fill("10");
    await page.getByLabel("交易日", { exact: true }).fill("2026-01-05");
    await click("保存收盘价");
    await page.locator(".sheet").waitFor({ state: "detached" });
    await page
      .locator(".assetDays")
      .filter({ hasText: "已记录 8 天" })
      .waitFor();
    assert.equal(await page.getByText(/最新快照日/).count(), 0);
    console.log(
      width,
      "history 7 → 8, edge dates and range transitions passed",
    );
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await server.close();
}
