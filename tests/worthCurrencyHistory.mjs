import { chromium } from "playwright";
import { preview } from "vite";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];
const evidence = process.env.WORTH_EVIDENCE;
if (evidence) mkdirSync(evidence, { recursive: true });

async function openMobilePage(width = 412, height = 892) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    isMobile: true,
    hasTouch: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    route.request().url().startsWith(url) ? route.continue() : route.abort(),
  );
  page.setDefaultTimeout(7000);
  await page.addInitScript((stamp) => {
    const NativeDate = Date;
    const shift = NativeDate.parse(stamp) - NativeDate.now();
    window.Date = class extends NativeDate {
      static now() {
        return NativeDate.now() + shift + Number(sessionStorage.advance || 0);
      }
      constructor(...args) {
        super(...(args.length ? args : [Date.now()]));
      }
    };
  }, "2026-12-29T10:00:00Z");

  const btn = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" }).last();
  const tap = async (...names) => {
    for (const name of names) await btn(name).tap();
  };
  const wait = (ms) => page.waitForTimeout(ms);
  const reload = async () => {
    await page.reload();
    await reveal(page);
  };
  const shift = async (hours) => {
    await page.evaluate((h) => {
      sessionStorage.advance = String(h * 3600000);
    }, hours);
    await reload();
  };
  const readDb = (...tables) =>
    page.evaluate(async (names) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(names);
      const rows = await Promise.all(
        names.map(
          (k) =>
            new Promise((resolve) => {
              const req = tx.objectStore(k).getAll();
              req.onsuccess = () => resolve(req.result);
            }),
        ),
      );
      db.close();
      return rows;
    }, tables);
  const writeDb = (rows) =>
    page.evaluate(async (inputs) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(Object.keys(inputs), "readwrite");
      for (const [table, records] of Object.entries(inputs)) {
        for (const record of records) tx.objectStore(table).put(record);
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = reject;
      });
      db.close();
    }, rows);
  const checkNoOverflow = async (label) => {
    const ok = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    assert.ok(ok, `horizontal overflow at ${label}`);
  };
  const shot = async (name) => {
    await wait(450);
    await checkNoOverflow(name);
    if (evidence) await page.screenshot({ path: `${evidence}/${name}.png` });
  };
  const openAssets = async () => {
    await tap("统计", "净资产视角");
    await page.locator(".worthHero").waitFor();
  };
  const openExchange = async () => {
    await tap("物品", "财务", "币种与汇率");
    await page.locator(".fxPanel").waitFor();
  };

  await page.goto(url);
  await reveal(page);
  return {
    page,
    errors,
    btn,
    tap,
    wait,
    reload,
    shift,
    readDb,
    writeDb,
    shot,
    openAssets,
    openExchange,
  };
}

try {
  // 1. Switch flow: 3 days of CNY via UI, cancel check, CNY -> USD -> CNY round-trip, same-day recalc
  {
    const ctx = await openMobilePage(412, 892);
    const {
      page,
      errors,
      btn,
      tap,
      wait,
      reload,
      shift,
      readDb,
      shot,
      openAssets,
      openExchange,
    } = ctx;
    try {
      await shift(-48); // 2026-12-27
      await tap("极速记一笔", "午餐", "1", "8", "记一笔");
      await btn("撤销").waitFor();
      await reload();
      await openAssets();
      await wait(300);

      await shift(-24); // 2026-12-28
      await openAssets();
      await wait(300);

      await shift(0); // 2026-12-29
      await openAssets();
      await tap("全部");
      await wait(350);
      assert.equal(
        (await page.locator(".assetDays").innerText()).trim(),
        "CNY · 已记录 3 天",
      );
      assert.equal(await page.locator(".assetOtherScope").count(), 0);

      await tap("查看每日明细");
      const originDialog = page.getByRole("dialog", { name: "每日明细" });
      await originDialog.waitFor();
      const originText = await originDialog.innerText();
      assert.match(originText, /当前主币 CNY · 共 3 天/);
      assert.equal(await originDialog.locator(".assetReading").count(), 3);
      await tap("取消");
      await originDialog.waitFor({ state: "detached" });

      // Open currency switch confirm (CNY -> USD) and test CANCEL leaves DB untouched
      await openExchange();
      await tap("主币种 CNY");
      await page.locator(".fxOption").filter({ hasText: "USD" }).tap();
      await btn("应用主币种").waitFor();
      const confirmUsd = page.getByRole("dialog", { name: "切换主币种 · USD" });
      const confirmUsdText = await confirmUsd.innerText();
      assert.doesNotMatch(confirmUsdText, /旧快照仍按原单位显示/);
      assert.match(confirmUsdText, /净资产旧快照保留原币不换算、不并线/);
      assert.match(confirmUsdText, /保留 CNY 2 天/);
      assert.match(confirmUsdText, /每日明细/);
      assert.match(confirmUsdText, /切回原主币/);
      assert.match(confirmUsdText, /今日按 USD 重算/);
      await shot("switch-confirm-usd");

      await tap("取消");
      await confirmUsd.waitFor({ state: "detached" });
      await btn("主币种 CNY").waitFor();
      const [snapsAfterCancel, itemsAfterCancel] = await readDb(
        "netWorthSnapshots",
        "items",
      );
      assert.equal(snapsAfterCancel.length, 3);
      assert.ok(snapsAfterCancel.every((r) => r.baseCurrency === "CNY"));
      assert.equal(itemsAfterCancel.length, 1);

      // Apply CNY -> USD
      await tap("主币种 CNY");
      await page.locator(".fxOption").filter({ hasText: "USD" }).tap();
      await btn("应用主币种").waitFor();
      await tap("应用主币种");
      await btn("主币种 USD").waitFor();
      await reload();

      // Check Assets from 统计 -> 净资产视角
      await openAssets();
      for (const rangeName of ["7 天", "30 天", "全部"]) {
        await tap(rangeName);
        await wait(250);
        assert.equal(
          (await page.locator(".assetDays").innerText()).trim(),
          "USD · 已记录 1 天",
        );
        const otherLine = await page.locator(".assetOtherScope").innerText();
        assert.match(otherLine, /另有 CNY 2 天保留原币/);
        assert.match(otherLine, /每日明细/);
        assert.match(otherLine, /切回原主币/);
      }
      // Single point only; no cross-currency curve line
      assert.equal(
        await page.locator(".assetPlot path[stroke-linejoin]").count(),
        0,
      );
      await page.locator(".worthChart").scrollIntoViewIfNeeded();
      await shot("switch-usd-trend");

      // Inspect 每日明细 in USD: shows 1 USD row + 2 preserved CNY rows in CNY
      await tap("查看每日明细");
      const usdDetails = page.getByRole("dialog", { name: "每日明细" });
      await usdDetails.waitFor();
      const usdDetailsText = await usdDetails.innerText();
      assert.match(usdDetailsText, /当前主币 · USD/);
      assert.match(usdDetailsText, /保留原币 · CNY/);
      assert.match(usdDetailsText, /切回主币种 CNY 可查看该币种走势/);
      assert.equal(await usdDetails.locator(".assetReading").count(), 3);
      const usdSr = await usdDetails
        .locator(".assetReading .sr-only")
        .allTextContents();
      assert.equal(usdSr[0], "−USD 2.69");
      assert.equal(usdSr[4], "−¥18.00");
      assert.equal(usdSr[8], "−¥18.00");
      await shot("switch-usd-details");
      await tap("取消");
      await usdDetails.waitFor({ state: "detached" });

      // Also verify 财务 -> 持仓与净资产 entry matches identically
      await tap("物品", "财务", "持仓与净资产");
      const financeAssets = page.getByRole("dialog", { name: "持仓与净资产" });
      await financeAssets.locator(".worthHero").waitFor();
      await wait(300);
      assert.equal(
        (await financeAssets.locator(".assetDays").innerText()).trim(),
        "USD · 已记录 1 天",
      );
      assert.match(
        await financeAssets.locator(".assetOtherScope").innerText(),
        /另有 CNY 2 天保留原币/,
      );
      await tap("返回财务");
      await financeAssets.waitFor({ state: "detached" });

      // Switch back USD -> CNY and verify exact restoration
      await tap("币种与汇率");
      await page.locator(".fxPanel").waitFor();
      await tap("主币种 USD");
      await page.locator(".fxOption").filter({ hasText: "CNY" }).tap();
      await btn("应用主币种").waitFor();
      const confirmCny = page.getByRole("dialog", { name: "切换主币种 · CNY" });
      const confirmCnyText = await confirmCny.innerText();
      assert.match(confirmCnyText, /切回 CNY 恢复 2 天原币走势/);
      assert.match(confirmCnyText, /今日按 CNY 重算/);
      await shot("switch-confirm-cny");
      await tap("应用主币种");
      await btn("主币种 CNY").waitFor();
      await reload();

      await openAssets();
      await tap("全部");
      await wait(350);
      assert.equal(
        (await page.locator(".assetDays").innerText()).trim(),
        "CNY · 已记录 3 天",
      );
      assert.equal(await page.locator(".assetOtherScope").count(), 0);
      assert.equal(
        await page.locator(".worthAmount .sr-only").innerText(),
        "−¥18.00",
      );
      await shot("switch-cny-restored");

      const [snapsRestored, itemsRestored] = await readDb(
        "netWorthSnapshots",
        "items",
      );
      assert.equal(itemsRestored.length, 1);
      assert.deepEqual(
        snapsRestored.map((r) => [
          r.date,
          r.baseCurrency,
          r.totalNetWorthCents,
        ]),
        [
          ["2026-12-27", "CNY", -1800],
          ["2026-12-28", "CNY", -1800],
          ["2026-12-29", "CNY", -1800],
        ],
      );

      // Same-day recalculation in USD: switch to USD, log another expense on 12-29, verify 12-29 updates in USD while 12-27/28 stay CNY -1800
      await openExchange();
      await tap("主币种 CNY");
      await page.locator(".fxOption").filter({ hasText: "USD" }).tap();
      await btn("应用主币种").waitFor();
      await tap("应用主币种");
      await btn("主币种 USD").waitFor();
      await tap("返回财务");
      await tap("账本", "极速记一笔", "午餐", "1", "记一笔");
      await btn("撤销").waitFor();
      await reload();
      await openAssets();
      await wait(350);
      assert.equal(
        await page.locator(".worthAmount .sr-only").innerText(),
        "−USD 3.69",
      );
      const [snapsRecalc] = await readDb("netWorthSnapshots");
      assert.deepEqual(
        snapsRecalc.map((r) => [r.date, r.baseCurrency, r.totalNetWorthCents]),
        [
          ["2026-12-27", "CNY", -1800],
          ["2026-12-28", "CNY", -1800],
          ["2026-12-29", "USD", -369],
        ],
      );

      assert.deepEqual(errors, []);
      console.log("Switch + cancel + round-trip + same-day recalc passed");
    } finally {
      await page.close();
    }
  }

  // 2. Mixed-currency legacy DB (History case) + return to same selected date + light theme
  {
    const ctx = await openMobilePage(390, 844);
    const {
      page,
      errors,
      btn,
      tap,
      wait,
      reload,
      readDb,
      writeDb,
      shot,
      openAssets,
      openExchange,
    } = ctx;
    try {
      const seeded = [
        ["2026-11-01", 12300, "CNY"],
        ["2026-12-15", 2500, "CNY"],
        ["2026-12-25", 4700], // legacy unmarked
        ["2026-12-27", 3100, "USD"],
        ["2026-12-28", 5000, "CNY"],
      ].map(([date, n, baseCurrency]) => ({
        date,
        ...(baseCurrency ? { baseCurrency } : {}),
        cashFlowNetCents: n,
        durableMarketCents: 0,
        holdingsMarketCents: 0,
        totalNetWorthCents: n,
      }));
      await writeDb({ netWorthSnapshots: seeded });
      await reload();

      await openAssets();
      for (const [rangeName, count] of [
        ["7 天", 3],
        ["30 天", 4],
        ["全部", 5],
      ]) {
        await tap(rangeName);
        await wait(250);
        assert.equal(
          (await page.locator(".assetDays").innerText()).trim(),
          `CNY · 已记录 ${count} 天`,
        );
        assert.match(
          await page.locator(".assetOtherScope").innerText(),
          /另有 USD 1 天保留原币/,
        );
      }

      // Select 2026-12-28, open 每日明细, close -> must return to 2026-12-28
      await tap("前一天");
      await wait(200);
      assert.equal(
        await page.locator(".worthChart .assetReading b").innerText(),
        "2026-12-28",
      );
      await tap("查看每日明细");
      const cnyDetails = page.getByRole("dialog", { name: "每日明细" });
      await cnyDetails.waitFor();
      assert.equal(await cnyDetails.locator(".assetReading").count(), 6);
      const cnyDetailsText = await cnyDetails.innerText();
      assert.match(cnyDetailsText, /当前主币 · CNY/);
      assert.match(cnyDetailsText, /保留原币 · USD/);
      assert.match(cnyDetailsText, /2026-12-25/);
      assert.match(cnyDetailsText, /¥47\.00/);
      assert.match(cnyDetailsText, /2026-12-27/);
      assert.match(cnyDetailsText, /USD 31\.00/);
      await tap("取消");
      await cnyDetails.waitFor({ state: "detached" });
      assert.equal(
        await page.locator(".worthChart .assetReading b").innerText(),
        "2026-12-28",
      );
      await tap("后一天");
      assert.equal(
        await page.locator(".worthChart .assetReading b").innerText(),
        "2026-12-29",
      );
      await tap("前一天");
      assert.equal(
        await page.locator(".worthChart .assetReading b").innerText(),
        "2026-12-28",
      );
      await tap("回到最新");
      assert.equal(
        await page.locator(".worthChart .assetReading b").innerText(),
        "2026-12-29",
      );

      // Switch CNY -> USD
      await openExchange();
      await tap("主币种 CNY");
      await page.locator(".fxOption").filter({ hasText: "USD" }).tap();
      await btn("应用主币种").waitFor();
      const mixConfirm = page.getByRole("dialog", { name: "切换主币种 · USD" });
      assert.match(
        await mixConfirm.innerText(),
        /USD 已有 1 天，另有 CNY 4 天保留原币/,
      );
      await tap("应用主币种");
      await btn("主币种 USD").waitFor();
      await reload();

      // Verify in light theme as well
      await tap("设置", "浅色");
      await page.locator('html[data-theme="light"]').waitFor();
      await openAssets();
      await tap("全部");
      await wait(300);
      assert.equal(
        (await page.locator(".assetDays").innerText()).trim(),
        "USD · 已记录 2 天",
      );
      assert.match(
        await page.locator(".assetOtherScope").innerText(),
        /另有 CNY 4 天保留原币/,
      );
      // 12-27 and 12-29 have a gap on 12-28 (CNY): must NOT connect across gap or zero-fill
      assert.equal(
        await page.locator(".assetPlot path[stroke-linejoin]").count(),
        0,
      );
      await page.locator(".worthChart").scrollIntoViewIfNeeded();
      await shot("history-usd-light-trend");

      await tap("查看每日明细");
      const mixUsdDetails = page.getByRole("dialog", { name: "每日明细" });
      await mixUsdDetails.waitFor();
      assert.equal(await mixUsdDetails.locator(".assetReading").count(), 6);
      const mixUsdSr = await mixUsdDetails
        .locator(".assetReading .sr-only")
        .allTextContents();
      // Top 2 USD rows: 12-29 (USD 0.00), 12-27 (USD 31.00)
      assert.equal(mixUsdSr[0], "USD 0.00");
      assert.equal(mixUsdSr[4], "USD 31.00");
      // Next 4 preserved CNY rows: 12-28 (¥50.00), 12-25 (¥47.00), 12-15 (¥25.00), 11-01 (¥123.00)
      assert.equal(mixUsdSr[8], "¥50.00");
      assert.equal(mixUsdSr[12], "¥47.00");
      assert.equal(mixUsdSr[16], "¥25.00");
      assert.equal(mixUsdSr[20], "¥123.00");
      await shot("history-usd-light-details");
      await tap("取消");
      await mixUsdDetails.waitFor({ state: "detached" });

      const [usdDb] = await readDb("netWorthSnapshots");
      assert.equal(
        usdDb.find((r) => r.date === "2026-12-25")?.baseCurrency,
        "CNY",
      );
      assert.equal(
        usdDb.find((r) => r.date === "2026-12-25")?.totalNetWorthCents,
        4700,
      );

      // Switch back USD -> CNY and verify full restoration
      await openExchange();
      await tap("主币种 USD");
      await page.locator(".fxOption").filter({ hasText: "CNY" }).tap();
      await btn("应用主币种").waitFor();
      assert.match(
        await page
          .getByRole("dialog", { name: "切换主币种 · CNY" })
          .innerText(),
        /CNY 已有 4 天，另有 USD 1 天保留原币/,
      );
      await tap("应用主币种");
      await btn("主币种 CNY").waitFor();
      await reload();
      await openAssets();
      await tap("全部");
      await wait(300);
      assert.equal(
        (await page.locator(".assetDays").innerText()).trim(),
        "CNY · 已记录 5 天",
      );
      assert.match(
        await page.locator(".assetOtherScope").innerText(),
        /另有 USD 1 天保留原币/,
      );

      assert.deepEqual(errors, []);
      console.log("History mixed-currency + legacy + light theme passed");
    } finally {
      await page.close();
    }
  }

  // 3. Zero-active + preserved-other-currency edge case (unpriced holding + old CNY snapshots -> switch to USD)
  {
    const ctx = await openMobilePage(412, 892);
    const {
      page,
      errors,
      btn,
      tap,
      wait,
      reload,
      writeDb,
      openAssets,
      openExchange,
    } = ctx;
    try {
      await writeDb({
        holdings: [
          {
            id: "h-unpriced",
            name: "合成未标价",
            market: "CN_A",
            symbol: "600099",
            currency: "CNY",
            shares: "10",
            updatedAt: 1,
          },
        ],
        netWorthSnapshots: [
          {
            date: "2026-12-27",
            baseCurrency: "CNY",
            cashFlowNetCents: 1000,
            durableMarketCents: 0,
            holdingsMarketCents: 0,
            totalNetWorthCents: 1000,
          },
          {
            date: "2026-12-28",
            baseCurrency: "CNY",
            cashFlowNetCents: 2000,
            durableMarketCents: 0,
            holdingsMarketCents: 0,
            totalNetWorthCents: 2000,
          },
        ],
      });
      await reload();
      await openExchange();
      await tap("主币种 CNY");
      await page.locator(".fxOption").filter({ hasText: "USD" }).tap();
      await btn("应用主币种").waitFor();
      await tap("应用主币种");
      await btn("主币种 USD").waitFor();
      await reload();

      await openAssets();
      await wait(300);
      await page
        .locator(".worthAmount")
        .filter({ hasText: "待补价" })
        .waitFor();
      const chartText = await page.locator(".worthChart").innerText();
      assert.match(chartText, /USD · 已记录 0 天/);
      assert.match(chartText, /另有 CNY 2 天保留原币/);
      await tap("查看每日明细");
      const zeroDialog = page.getByRole("dialog", { name: "每日明细" });
      await zeroDialog.waitFor();
      assert.equal(await zeroDialog.locator(".assetReading").count(), 2);
      const zeroSr = await zeroDialog
        .locator(".assetReading .sr-only")
        .allTextContents();
      assert.equal(zeroSr[0], "¥20.00");
      assert.equal(zeroSr[4], "¥10.00");
      await tap("取消");
      await zeroDialog.waitFor({ state: "detached" });

      assert.deepEqual(errors, []);
      console.log("Zero-active + preserved-other-currency edge case passed");
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
