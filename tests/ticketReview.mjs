import { checkCash } from "./checkCash.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, background } from "./reveal.mjs";
const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];
async function start(width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    timezoneId: "America/Los_Angeles",
    reducedMotion: "no-preference",
    ...(process.env.VIDEO ? { recordVideo: { dir: process.env.VIDEO } } : {}),
  });
  await context.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  if (process.env.VIDEO) {
    const c = await page.context().newCDPSession(page);
    await c.send("Network.enable");
    await c.send("Network.setCacheDisabled", { cacheDisabled: true });
    await c.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: 200000,
      uploadThroughput: 95000,
    });
  }
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const tap = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  await page.clock.setFixedTime(new Date("2026-04-08T02:00:00Z"));
  await page.goto(url, { timeout: 30000 });
  await reveal(page);
  await tap("财务");
  await tap("周期账单");
  return { page, button, tap, field };
}
async function visual(width, height) {
  const { page, tap, button, field } = await start(width, height);
  const failures = [];
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  const add = button("新增");
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".detail")].every(
          (e) => getComputedStyle(e).opacity === "1",
        ),
      );
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
      });
    }
  };
  const header = await add.boundingBox();
  if (header.width < header.height || header.height > 70)
    failures.push("新增竖排");
  await shot("header");
  await add.click();
  await field("原币金额").fill("12345.67");
  await field("原币金额").blur();
  if (
    await field("原币金额").evaluate((e) => e.scrollWidth > e.clientWidth + 1)
  )
    failures.push("小数裁切");
  await field("原币金额").scrollIntoViewIfNeeded();
  await shot("amount");
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  for (const [name, date] of [
    ["房租", "2026-05-08"],
    ["会员", "2026-04-10"],
    ["影音", "2026-04-09"],
  ]) {
    if (name !== "房租") await tap("新增");
    await field("计划名称").fill(name);
    await field("原币金额").fill("300");
    await field("首扣日").fill(date);
    await tap("保存计划");
    await page.locator(".chargeTicket .ticketHead").getByText(name).waitFor();
  }
  const stub = page.locator(".ticketStub button").filter({ hasText: "房租" });
  await stub.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    window.framesSeen = [];
    const start = performance.now();
    function observe() {
      const front = document.querySelector(".chargeTicket");
      const box = front.querySelector(".contract").getBoundingClientRect();
      const heads = [...document.querySelectorAll(".ticketHead")].map((e) =>
        e.getBoundingClientRect(),
      );
      window.framesSeen.push({
        y: heads[0].top,
        overlap: heads.some(
          (h) => h.top < box.bottom - 1 && h.bottom > box.top + 1,
        ),
      });
      if (performance.now() - start < 700) requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
  });
  await stub.click();
  await page.waitForTimeout(70);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(
    () =>
      new Promise((r) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            window.cut = window.framesSeen.length;
            r();
          }),
        ),
      ),
  );
  await page.waitForTimeout(420);
  const samples = await page.evaluate(() => ({
    overlap: window.framesSeen.some((f) => f.overlap),
    positions: window.framesSeen.slice(window.cut).map((f) => f.y),
  }));
  assert(samples.positions.length > 1);
  if (samples.overlap) failures.push("卡头覆盖金额");
  if (Math.max(...samples.positions) - Math.min(...samples.positions) > 1)
    failures.push("减弱后仍移动");
  await button("跳过 2026-05-08").focus();
  await page.keyboard.press("Enter");
  await button("确认跳过").focus();
  await page.keyboard.press("Enter");
  await button("跳过 2026-06-08").waitFor();
  const undo = button("撤销");
  await undo.waitFor();
  if ((await undo.boundingBox()).height < 48) failures.push("撤销热区不足");
  await page.waitForTimeout(200);
  for (let i = 0; i < 22; i++) {
    if (await undo.evaluate((e) => e === document.activeElement)) break;
    if (
      await page.evaluate(() => {
        const e = document.activeElement,
          b = e.getBoundingClientRect();
        return (
          e.tagName === "BUTTON" &&
          !e.contains(
            document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2),
          )
        );
      })
    )
      failures.push("焦点被挡");
    await page.keyboard.press("Tab");
  }
  if (!(await undo.evaluate((e) => e === document.activeElement)))
    failures.push("撤销无法聚焦");
  await shot("keyboard");
  console.log(width, failures);
  assert.deepEqual(failures, []);
  await page.keyboard.press("Enter");
  await button("跳过 2026-05-08").waitFor();
  await tap("跳过 2026-05-08");
  await tap("确认跳过");
  await undo.waitFor();
  await page.reload();
  await reveal(page);
  await tap("财务");
  await tap("周期账单");
  const rent = page.locator(".ticketStub button").filter({ hasText: "房租" });
  await rent.click();
  assert.equal(
    await page
      .locator(".chargeTicket")
      .evaluate((e) => getComputedStyle(e).animationName),
    "none",
  );
  await tap("恢复 2026-05-08");
  await button("跳过 2026-05-08").waitFor();
  await page.close();
}
async function restoreAfterPause(paused) {
  const { page, tap, field, button } = await start(390, 844);
  await tap("记房租");
  await field("原币金额").fill("1200");
  await field("首扣日").fill("2026-04-09");
  await field("到期自动记账").check();
  await tap("保存计划");
  await tap("跳过 2026-04-09");
  await tap("确认跳过");
  await button("恢复 2026-04-09").waitFor();
  const toggle = page.getByRole("switch", { name: "启用计划" });
  if (paused) {
    await toggle.click();
    await tap("确认");
    await page.getByText("已暂停", { exact: true }).waitFor();
  }
  await page.clock.setFixedTime(new Date("2026-04-10T05:00:00Z"));
  await page.reload();
  await reveal(page);
  await tap("财务");
  await tap("周期账单");
  if (paused) {
    await toggle.click();
    await tap("确认");
    await button("跳过 2026-05-09").waitFor();
  }
  await tap("恢复 2026-04-09");
  const dialog = page.getByRole("dialog", { name: "确认操作" });
  await dialog.waitFor();
  if (process.env.SHOTS) await page.waitForTimeout(900);
  if (process.env.SHOTS)
    await page.screenshot({
      path: process.env.SHOTS + "/restore-" + paused + ".png",
      animations: "disabled",
    });
  assert.match(
    await dialog.innerText(),
    paused ? /暂停期间.*不补记/ : /自动记账/,
  );
  await tap("确认恢复");
  await page
    .locator('[aria-label="恢复 2026-04-09"]')
    .waitFor({ state: "detached" });
  await button("跳过 2026-05-09").waitFor();
  if (!paused) await button("撤销入账").waitFor();
  await page.reload();
  await reveal(page);
  const counts = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tables = ["cashFlows", "postings", "charges"];
    const tx = db.transaction(tables);
    const [flows, posts, rules] = tables.map((t) => tx.objectStore(t).getAll());
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    return [flows.result.length, posts.result.length, rules.result[0].skip];
  });
  assert.deepEqual(counts, paused ? [0, 0, []] : [1, 1, []]);
  await page.close();
}

async function restoreAutoPostEligibility() {
  for (const rateDay of [undefined, "2026-04-10", "2026-04-09"]) {
    const { page, tap, field, button } = await start(412, 915);
    await tap("记房租");
    await page.locator(".chargeForm .amountPair select").selectOption("USD");
    await field("原币金额").fill("1200");
    await field("首扣日").fill("2026-04-09");
    await field("到期自动记账").check();
    await tap("保存计划");
    await tap("跳过 2026-04-09");
    await tap("确认跳过");
    await button("恢复 2026-04-09").waitFor();
    await page.clock.setFixedTime(new Date("2026-04-10T03:00:00Z"));
    if (rateDay) {
      await page.evaluate(async (date) => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("WorthIt");
          req.onsuccess = () => resolve(req.result);
        });
        const tx = db.transaction("fxCache", "readwrite");
        tx.objectStore("fxCache").put({
          currency: "USD",
          baseCurrency: "CNY",
          date,
          checkedOn: "2026-04-10",
          rateToBase: "7",
        });
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = reject;
        });
        db.close();
      }, rateDay);
    }
    const reopen = async () => {
      await page.reload();
      await reveal(page);
      await tap("财务");
      await tap("周期账单");
    };
    await reopen();
    await tap("恢复 2026-04-09");
    const dialog = page.getByRole("dialog", { name: "确认操作" });
    await dialog.waitFor();
    const message = await dialog.innerText();
    const eligible = rateDay === "2026-04-09";
    if (eligible) {
      assert.match(message, /恢复后将按计划自动记账/);
    } else {
      assert.doesNotMatch(message, /恢复后将按计划自动记账/);
      assert.match(message, /缺少该日及之前汇率.*暂不自动记账/);
    }
    await tap("确认恢复");
    await dialog.waitFor({ state: "detached" });
    await page
      .locator('[aria-label="恢复 2026-04-09"]')
      .waitFor({ state: "detached" });
    await reopen();
    const counts = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tables = ["cashFlows", "postings", "charges"];
      const tx = db.transaction(tables);
      const [flows, posts, rules] = tables.map((t) =>
        tx.objectStore(t).getAll(),
      );
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      return [flows.result.length, posts.result.length, rules.result[0].skip];
    });
    assert.deepEqual(counts, eligible ? [1, 1, []] : [0, 0, []]);
    if (!eligible) {
      assert(await button("记这一期").isDisabled());
      await page.locator(".tear input").fill("7");
      await button("记这一期").evaluate((el) => {
        el.click();
        el.click();
      });
      await button("撤销入账").waitFor();
      await reopen();
      const afterManual = await page.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("WorthIt");
          req.onsuccess = () => resolve(req.result);
        });
        const tx = db.transaction(["cashFlows", "postings"]);
        const flows = tx.objectStore("cashFlows").getAll();
        const posts = tx.objectStore("postings").getAll();
        await new Promise((resolve) => (tx.oncomplete = resolve));
        db.close();
        return [
          flows.result.length,
          posts.result.length,
          posts.result[0].amount,
        ];
      });
      assert.deepEqual(afterManual, [1, 1, 840000]);
    }
    await page.close();
  }

  // Insufficient debit balance: restore dialog warns instead of promising auto-post.
  {
    const { page, tap, field, button } = await start(412, 915);
    await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(
        ["accounts", "pots", "potBalances"],
        "readwrite",
      );
      tx.objectStore("accounts").add({
        id: "low-card",
        name: "储蓄卡",
        type: "debit",
        last4: "2026",
        themeToken: "metal",
        order: 0,
        archived: false,
        isDefault: true,
      });
      tx.objectStore("pots").add({
        id: "low-pot",
        accountId: "low-card",
        isPrimary: true,
        order: 0,
        name: "日常",
        interestMode: "none",
        defaultApyBps: 0,
      });
      tx.objectStore("potBalances").add({
        id: "low-slot",
        potId: "low-pot",
        currency: "CNY",
        balanceCents: 8000,
        updatedAt: 1,
      });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = reject;
      });
      db.close();
    });
    const reopen = async () => {
      await page.reload();
      await reveal(page);
      await tap("财务");
      await tap("周期账单");
    };
    await reopen();
    await tap("记房租");
    await field("原币金额").fill("1200");
    await field("首扣日").fill("2026-04-09");
    await field("到期自动记账").check();
    await tap("保存计划");
    await tap("跳过 2026-04-09");
    await tap("确认跳过");
    await button("恢复 2026-04-09").waitFor();
    await page.clock.setFixedTime(new Date("2026-04-10T03:00:00Z"));
    await reopen();
    await tap("恢复 2026-04-09");
    const dialog = page.getByRole("dialog", { name: "确认操作" });
    await dialog.waitFor();
    const message = await dialog.innerText();
    assert.doesNotMatch(message, /恢复后将按计划自动记账/);
    assert.match(message, /付款账户余额不足或不可用.*暂不自动记账/);
    await tap("确认恢复");
    await dialog.waitFor({ state: "detached" });
    await page
      .locator('[aria-label="恢复 2026-04-09"]')
      .waitFor({ state: "detached" });
    await reopen();
    const counts = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tables = ["cashFlows", "postings", "charges"];
      const tx = db.transaction(tables);
      const [flows, posts, rules] = tables.map((t) =>
        tx.objectStore(t).getAll(),
      );
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      return [flows.result.length, posts.result.length, rules.result[0].skip];
    });
    assert.deepEqual(counts, [0, 0, []]);
    await page.close();
  }

  // Concurrent state changes while confirmation dialog is open:
  // 1) balance 80 -> 100 (needs_balance -> auto_post)
  // 2) balance 100 -> 80 (auto_post -> needs_balance)
  for (const fundedFirst of [false, true]) {
    const { page, tap, field, button } = await start(412, 915);
    await page.evaluate(
      async (initialBalance) => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("WorthIt");
          req.onsuccess = () => resolve(req.result);
        });
        const tx = db.transaction(
          ["accounts", "pots", "potBalances"],
          "readwrite",
        );
        tx.objectStore("accounts").add({
          id: "race-card",
          name: "储蓄卡",
          type: "debit",
          last4: "2027",
          themeToken: "metal",
          order: 0,
          archived: false,
          isDefault: true,
        });
        tx.objectStore("pots").add({
          id: "race-pot",
          accountId: "race-card",
          isPrimary: true,
          order: 0,
          name: "日常",
          interestMode: "none",
          defaultApyBps: 0,
        });
        tx.objectStore("potBalances").add({
          id: "race-slot",
          potId: "race-pot",
          currency: "CNY",
          balanceCents: initialBalance,
          updatedAt: 1,
        });
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = reject;
        });
        db.close();
      },
      fundedFirst ? 10000 : 8000,
    );
    const reopen = async () => {
      await page.reload();
      await reveal(page);
      await tap("财务");
      await tap("周期账单");
    };
    const readState = () =>
      page.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("WorthIt");
          req.onsuccess = () => resolve(req.result);
        });
        const tables = ["potBalances", "charges", "cashFlows", "postings"];
        const tx = db.transaction(tables);
        const [slots, rules, flows, posts] = tables.map((t) =>
          tx.objectStore(t).getAll(),
        );
        await new Promise((resolve) => (tx.oncomplete = resolve));
        db.close();
        return [
          slots.result[0].balanceCents,
          rules.result[0].skip,
          flows.result.length,
          posts.result.filter((p) => !p.skipped).length,
          posts.result.filter((p) => p.skipped).length,
        ];
      });
    await reopen();
    await tap("记房租");
    await field("原币金额").fill("100");
    await field("首扣日").fill("2026-04-09");
    await field("到期自动记账").check();
    await tap("保存计划");
    await tap("跳过 2026-04-09");
    await tap("确认跳过");
    await button("恢复 2026-04-09").waitFor();
    await page.clock.setFixedTime(new Date("2026-04-10T03:00:00Z"));
    await reopen();
    await tap("恢复 2026-04-09");
    const dialog = page.getByRole("dialog", { name: "确认操作" });
    await dialog.waitFor();
    const initialMsg = await dialog.innerText();
    assert.match(
      initialMsg,
      fundedFirst ? /恢复后将按计划自动记账/ : /付款账户余额不足或不可用/,
    );
    // Peer tab changes balance in the opposite direction while dialog stays open.
    const peer = await page.context().newPage();
    await peer.goto(url, { timeout: 30000 });
    await reveal(peer);
    if (fundedFirst) {
      for (const name of ["账本", "极速记一笔", "午餐", "2", "0", "记一笔"])
        await peer.getByRole("button", { name, exact: true }).last().click();
      await peer
        .locator(".entry")
        .filter({ hasText: "午餐" })
        .first()
        .waitFor();
    } else {
      for (const name of [
        "账本",
        "极速记一笔",
        "入账",
        "奖金",
        "2",
        "0",
        "记入账",
      ])
        await peer.getByRole("button", { name, exact: true }).last().click();
      await peer
        .locator(".entry")
        .filter({ hasText: "奖金" })
        .first()
        .waitFor();
    }
    await peer.close();
    await page.bringToFront();
    await tap("确认恢复");
    await dialog
      .getByRole("alert")
      .getByText(/入账条件已变化/)
      .waitFor();
    assert.deepEqual(
      await readState(),
      fundedFirst
        ? [8000, ["2026-04-09"], 0, 0, 1]
        : [10000, ["2026-04-09"], 1, 0, 1],
    );
    // Dismiss stale dialog, re-open to see updated promise, then confirm cleanly.
    await tap("取消");
    await dialog.waitFor({ state: "detached" });
    await tap("恢复 2026-04-09");
    await dialog.waitFor();
    assert.match(
      await dialog.innerText(),
      fundedFirst ? /付款账户余额不足或不可用/ : /恢复后将按计划自动记账/,
    );
    await tap("确认恢复");
    await dialog.waitFor({ state: "detached" });
    await page
      .locator('[aria-label="恢复 2026-04-09"]')
      .waitFor({ state: "detached" });
    await reopen();
    assert.deepEqual(
      await readState(),
      fundedFirst ? [8000, [], 0, 0, 0] : [0, [], 2, 1, 0],
    );
    await page.close();
  }

  // 3) FX quote arrives while needs_fx confirmation dialog stays open.
  {
    const { page, tap, field, button } = await start(412, 915);
    await tap("记房租");
    await page.locator(".chargeForm .amountPair select").selectOption("USD");
    await field("原币金额").fill("1200");
    await field("首扣日").fill("2026-04-09");
    await field("到期自动记账").check();
    await tap("保存计划");
    await tap("跳过 2026-04-09");
    await tap("确认跳过");
    await button("恢复 2026-04-09").waitFor();
    await page.clock.setFixedTime(new Date("2026-04-10T03:00:00Z"));
    const reopen = async () => {
      await page.reload();
      await reveal(page);
      await tap("财务");
      await tap("周期账单");
    };
    await reopen();
    await tap("恢复 2026-04-09");
    const dialog = page.getByRole("dialog", { name: "确认操作" });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /缺少该日及之前汇率.*暂不自动记账/);
    await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction("fxCache", "readwrite");
      tx.objectStore("fxCache").put({
        currency: "USD",
        baseCurrency: "CNY",
        date: "2026-04-09",
        checkedOn: "2026-04-10",
        rateToBase: "7",
      });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = reject;
      });
      db.close();
    });
    await tap("确认恢复");
    await dialog
      .getByRole("alert")
      .getByText(/入账条件已变化/)
      .waitFor();
    await tap("取消");
    await dialog.waitFor({ state: "detached" });
    await tap("恢复 2026-04-09");
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /恢复后将按计划自动记账/);
    await tap("确认恢复");
    await dialog.waitFor({ state: "detached" });
    await page
      .locator('[aria-label="恢复 2026-04-09"]')
      .waitFor({ state: "detached" });
    await reopen();
    const afterFx = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(["charges", "cashFlows", "postings"]);
      const rules = tx.objectStore("charges").getAll();
      const flows = tx.objectStore("cashFlows").getAll();
      const posts = tx.objectStore("postings").getAll();
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      return [
        rules.result[0].skip,
        flows.result.length,
        posts.result.length,
        posts.result[0]?.amount,
      ];
    });
    assert.deepEqual(afterFx, [[], 1, 1, 840000]);
    await page.close();
  }
}

async function pricePreview() {
  const { page, field, tap } = await start(412, 892);
  await tap("记房租");
  await field("原币金额").fill("60");
  await field("本人承担（%）").fill("50");
  await page
    .getByRole("combobox", { name: "周期", exact: true })
    .selectOption("double");
  await field("首扣日").fill("2026-12-31");
  await tap("保存计划");
  await tap("编辑计划");
  const effective = field("改价生效期");
  await effective.selectOption("2027-02-28");
  await field("原币金额").fill("120");
  const preview = page.locator(".planShare");
  for (const custom of [false, true]) {
    if (custom) {
      await effective.selectOption("custom");
      await field("指定扣费日").fill("2027-02-28");
    }
    if (process.env.SHOTS) await page.waitForTimeout(900);
    if (process.env.SHOTS)
      await page.screenshot({
        path: process.env.SHOTS + "/price-" + custom + ".png",
        animations: "disabled",
      });
    const text = await preview.innerText();
    assert.match(text, /2027-02-28.*我付/s);
    assert.match(text, /60\.00/);
    assert.match(text, /0\.98/);
  }
  await tap("保存计划");
  await page.locator(".chargeForm").waitFor({ state: "detached" });
  assert.match(await page.locator(".contract").innerText(), /30\.00/);
  await tap("跳过 2026-12-31");
  await tap("确认跳过");
  await page.getByRole("button", { name: "跳过 2027-02-28" }).waitFor();
  assert.match(await page.locator(".contract").innerText(), /60\.00/);
  await page.close();
}

async function saveAndView() {
  const { page, tap, field } = await start(412, 892);
  await tap("返回");
  await tap("物品");
  await page.locator(".dock .add").click();
  await tap("房租");
  await field("原币金额").fill("1200");
  await field("首扣日").fill("2026-12-30");
  // Abort the first real write. A failed save must keep the form and its draft.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "charges") {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return put.apply(this, args);
    };
  });
  await tap("保存并查看计划");
  await page.locator(".chargeForm [role=alert]").waitFor();
  assert.equal(await field("原币金额").inputValue(), "1200");
  assert.equal(await page.locator(".chargeWall").count(), 0);
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".chargeForm").parentElement)
        .opacity === "1",
  );
  await page.evaluate(() => {
    window.wrongTickets = [];
    const observer = new MutationObserver(() => {
      const wall = document.querySelector(".chargeWall");
      if (!wall) return;
      const name = wall.querySelector(".chargeTicket .ticketHead")?.textContent;
      if (!name?.includes("房租")) window.wrongTickets.push(name ?? "空模板");
      else observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.framesSeen = [];
    function observe() {
      const opacity = (selector) => {
        const panel = document.querySelector(selector)?.closest(".detail");
        return panel ? Number(getComputedStyle(panel).opacity) : 0;
      };
      const form = opacity(".chargeForm"),
        wall = opacity(".chargeWall");
      window.framesSeen.push([form, wall]);
      if (wall < 1) requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
  });
  await tap("保存并查看计划");
  await page.locator(".chargeTicket .ticketHead").getByText("房租").waitFor();
  await page.locator(".chargeForm").waitFor({ state: "detached" });
  await page.waitForFunction(() => window.framesSeen.at(-1)?.[1] === 1);
  const frames = await page.evaluate(() => window.framesSeen);
  if (process.env.SHOTS) console.log("handoff", JSON.stringify(frames));
  assert.deepEqual(await page.evaluate(() => window.wrongTickets), []);
  assert(frames.length > 0);
  assert(
    !frames.some(([form, wall]) => form < 0.95 && wall < 0.95),
    JSON.stringify(frames),
  );
  await page.close();
}

async function cycleDates() {
  const { page, tap, field } = await start(390, 844);
  page.setDefaultTimeout(12000);
  await tap("返回");
  await tap("物品");
  for (const [unit, end, seed] of [
    ["week", "2027-01-07", "房租"],
    ["month", "2027-01-31", "会员"],
    ["double", "2027-02-28", "自定义"],
    ["quarter", "2027-03-31", "自定义"],
    ["halfYear", "2027-06-30", "自定义"],
    ["year", "2027-12-31", "自定义"],
    ["days", "2027-01-10", "自定义"],
  ]) {
    await page.locator(".dock .add").click();
    await tap(seed);
    if (seed === "自定义") await field("计划名称").fill(unit);
    await field("原币金额").fill("60");
    await field("本人承担（%）").fill("50");
    await page
      .getByRole("combobox", { name: "周期", exact: true })
      .selectOption(unit);
    if (unit === "days") await field("间隔天数").fill("10");
    await field("首扣日").fill("2026-12-31");
    const last = field("结束日（含当天，可选）");
    await last.fill("2026-12-30");
    await tap("保存并查看计划");
    await page.getByText("结束日不能早于首扣日").waitFor();
    await last.fill(end);
    await page.getByText("2026-12-31 → " + end, { exact: false }).waitFor();
    await tap("保存并查看计划");
    await page.locator(".chargeForm").waitFor({ state: "detached" });
    const ticket = page.locator(".chargeTicket");
    await ticket
      .locator(".ticketHead")
      .getByText(seed === "自定义" ? unit : seed, { exact: true })
      .waitFor();
    assert.match(await ticket.locator(".contract").innerText(), /30\.00/);
    await tap("跳过 2026-12-31");
    await page.getByText(new RegExp("下期 " + end)).waitFor();
    await tap("确认跳过");
    await ticket.getByRole("button", { name: "跳过 " + end }).waitFor();
    await tap("返回");
  }
  await page.reload();
  await reveal(page);
  await tap("财务");
  await tap("周期账单");
  assert.equal(await page.locator(".ticketHead").count(), 7);
  await page.close();
}

async function keepPlan() {
  const { page, tap, field, button } = await start(412, 892);
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".detail,.layer.bottom")].every(
          (el) => getComputedStyle(el).opacity === "1",
        ),
      );
      await page.waitForTimeout(700);
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + name + ".png",
      });
    }
  };
  await page.clock.setFixedTime(new Date("2026-12-29T05:00:00Z"));
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(["accounts", "pots", "potBalances"], "readwrite");
    tx.objectStore("accounts").add({
      id: "card",
      name: "测试卡",
      type: "debit",
      last4: "1021",
      themeToken: "metal",
      order: 0,
      archived: false,
      isDefault: true,
    });
    tx.objectStore("pots").add({
      id: "pot",
      accountId: "card",
      isPrimary: true,
      order: 0,
      name: "日常",
      interestMode: "none",
      defaultApyBps: 0,
    });
    tx.objectStore("potBalances").add({
      id: "slot",
      potId: "pot",
      currency: "CNY",
      balanceCents: 8000,
      updatedAt: 1,
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = reject;
    });
    db.close();
  });
  const check = async (balance, count) => {
    const state = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tables = ["potBalances", "cashFlows", "charges"];
      const tx = db.transaction(tables);
      const requests = tables.map((t) => tx.objectStore(t).getAll());
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
      const [pots, flows, plans] = requests.map((r) => r.result);
      return [
        pots[0].balanceCents,
        flows.length,
        plans.find((p) => p.name === "房租").amountMinor,
        plans.length,
      ];
    });
    assert.deepEqual(state, [balance, count, 120000, 2]);
  };
  const reopen = async () => {
    await page.reload();
    await reveal(page);
    await tap("财务");
    await tap("周期账单");
  };
  await reopen();
  for (const [name, amount, date] of [
    ["房租", "1200", "2026-12-30"],
    ["会员", "24", "2026-12-29"],
  ]) {
    await tap("新增");
    await field("计划名称").fill(name);
    await field("原币金额").fill(amount);
    await field("首扣日").fill(date);
    await tap("保存计划");
    await page.locator(".chargeTicket .ticketHead").getByText(name).waitFor();
  }
  await reopen();
  const ticket = page.locator(".chargeTicket");
  await button("记这一期").waitFor();
  await shot("current");
  await tap("跳过 2026-12-29");
  await tap("取消");
  await check(8000, 0);
  await tap("跳过 2026-12-29");
  await shot("confirm");
  await tap("确认跳过");
  await button("恢复 2026-12-29").waitFor();
  await shot("skipped");
  assert.match(await ticket.innerText(), /会员/);
  assert.match(await ticket.innerText(), /2027-01-29/);
  await check(8000, 0);
  await reopen();
  await page.locator(".ticketStub button").filter({ hasText: "会员" }).click();
  await tap("恢复 2026-12-29");
  await button("记这一期").waitFor();
  await check(8000, 0);
  await button("记这一期").evaluate((el) => {
    el.click();
    el.click();
  });
  await button("撤销入账").waitFor();
  await check(5600, 1);
  assert.equal(
    await ticket.evaluate((card) => card.scrollLeft),
    0,
    "恢复后票面横移",
  );
  await shot("paid");
  await reopen();
  await check(5600, 1);
  await tap("跳过 2026-12-30");
  await tap("确认跳过");
  await button("恢复 2026-12-30").waitFor();
  assert.match(await ticket.innerText(), /2027-01-30/);
  await shot("rent");
  await reopen();
  await page.locator(".ticketStub button").filter({ hasText: "房租" }).click();
  await tap("恢复 2026-12-30");
  await button("跳过 2026-12-30").waitFor();
  await check(5600, 1);
  const toggle = page.getByRole("switch", { name: "启用计划" });
  await toggle.click();
  await tap("取消");
  assert(await toggle.isChecked());
  await toggle.click();
  await tap("确认");
  await ticket.getByText("已暂停").waitFor();
  await shot("paused");
  await page.clock.setFixedTime(new Date("2026-12-31T05:00:00Z"));
  await reopen();
  await page.locator(".ticketStub button").filter({ hasText: "房租" }).click();
  await toggle.click();
  await tap("确认");
  await button("跳过 2027-01-30").waitFor();
  await check(5600, 1);
  await shot("resumed");
  await page.close();
}

async function settlement() {
  const { page, tap, field } = await start(390, 844);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tap("记房租");
  await field("原币金额").fill("600");
  await field("本人承担（%）").fill("50");
  await field("标签").fill("合租");
  await field("首扣日").fill("2026-04-08");
  await field("到期自动记账").check();
  await tap("保存计划");
  await page.getByText("撤销入账", { exact: true }).waitFor();
  await page.reload();
  await reveal(page);
  await tap("账本");
  await tap("极速记一笔");
  await tap("午餐");
  await tap("1");
  await tap("8");
  await tap("记一笔");
  await page.locator(".entry").filter({ hasText: "午餐" }).waitFor();
  await tap("统计");
  await tap("总账视角");
  await checkCash(page, "¥318.00");
  const total = page.locator(".startup-total .sr-only");
  assert.equal(await total.textContent(), "¥28.00");
  const living = page.locator(".living");
  await living.getByRole("button", { name: /周期扣费 · 94.34%/ }).click();
  await checkCash(page, "¥318.00", "¥300.00");
  await living.getByText(/房租/).first().click();
  await page.getByText(/已锁定 · 1 CNY/).waitFor();
  await tap("完成");
  await tap("2026-04-08");
  assert.equal(await living.getByText(/房租/).count(), 2);
  assert.equal(await living.getByText("午餐").count(), 0);
  await tap("清除分类筛选");
  await tap("统计筛选");
  await tap("#合租");
  await tap("应用");
  await checkCash(page, "¥300.00");
  assert.equal(await total.textContent(), "¥28.00");
  await tap("统计筛选");
  await tap("送女朋友");
  await tap("应用");
  await checkCash(page, "¥0.00");
  assert.equal(await total.count(), 0);
  await page.close();
  console.log("mixed cash, category, date, tag and owner passed");
}
async function periods() {
  const { page, tap, field, button } = await start(390, 844);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tap("记房租");
  await field("原币金额").fill("300");
  await field("首扣日").fill("2026-01-08");
  await page.getByText(/历史未记 3 期 · 已选 0 期/).waitFor();
  await field("补记 2026-02-08").check();
  await tap("保存计划");
  const history = page.locator(".ticketHistory");
  await history.getByText(/2026-02-08/).waitFor();
  assert.doesNotMatch(await history.innerText(), /2026-0[13]-08/);
  await tap("编辑计划");
  await field("改价生效期").selectOption("2026-05-08");
  await field("原币金额").fill("600");
  await tap("保存计划");
  await tap("记这一期");
  await history.getByText(/2026-04-08/).waitFor();
  assert.doesNotMatch(await history.innerText(), /600\.00/);
  assert.match(await page.locator(".contract").innerText(), /600\.00/);
  await tap("返回");
  await page.locator(".payLink:visible").click();
  await field("税后到手").fill("12000");
  await tap("保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await tap("返回");
  await tap("周期账单");
  await tap("新增");
  await field("计划名称").fill("五月");
  await field("原币金额").fill("310");
  await field("首扣日").fill("2026-05-01");
  await field("到期自动记账").check();
  await tap("保存计划");
  await button("跳过 2026-05-01").waitFor();
  await tap("返回");
  await tap("统计");
  await tap("总账视角");
  const summary = page.locator(".sunrise");
  await page
    .locator(".living")
    .getByText(/2026-04-01 — 2026-04-08/)
    .waitFor();
  await checkCash(page, "¥300.00");
  await tap("统计筛选");
  await tap("本年");
  await tap("应用");
  await checkCash(page, "¥600.00");
  await tap("2026-02");
  await page
    .locator(".living")
    .getByText(/2026-02-08 · 本人实付/)
    .waitFor();
  await tap("统计筛选");
  await tap("本月");
  await tap("应用");
  await page.clock.setFixedTime(new Date("2026-04-30T16:01:00Z"));
  await background(page);
  await reveal(page);
  await page
    .locator(".living")
    .getByText(/2026-05-01 — 2026-05-01/)
    .waitFor();
  await page
    .getByText(/已记五月/)
    .first()
    .waitFor();
  await summary
    .locator(".display")
    .getByText(/20\.00/)
    .first()
    .waitFor();
  await checkCash(page, "¥310.00");
  await tap("物品");
  await tap("账本");
  assert.equal(
    await page
      .locator(".flowTotals div")
      .filter({ hasText: "生活支出" })
      .locator(".sr-only")
      .textContent(),
    "¥310.00",
  );
  await tap("统计");
  await page.getByRole("button", { name: /用本人估算看今日回本/ }).click();
  await page
    .locator(".earnings-result")
    .getByText(/20\.00/)
    .first()
    .waitFor();
  await page.close();
  console.log(
    "Shanghai month rollover, resume receipt, price schedule and backfill passed",
  );
}
try {
  if (!process.env.WIDTH) {
    await pricePreview();
    await saveAndView();
    await restoreAfterPause(true);
    await restoreAfterPause(false);
    await restoreAutoPostEligibility();
    await cycleDates();
    await keepPlan();
    await settlement();
    await periods();
  }
  for (const [w, h] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ])
    if (!process.env.WIDTH || +process.env.WIDTH === w) await visual(w, h);
} finally {
  await browser.close();
  await server.close();
}
