import { saveDock } from "./saveDock.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
import { background, reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const button = (p, name) => p.getByRole("button", { name, exact: true }).last();
async function open(ctx) {
  const page = await ctx.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  return page;
}
async function center(control) {
  const { x, y, width, height } = await control.boundingBox();
  return [x + width / 2, y + height / 2];
}
async function firstTap(page) {
  const settings = button(page, "设置");
  const point = await center(settings);
  assert(
    await settings.evaluate(
      (el, [x, y]) => el.contains(document.elementFromPoint(x, y)),
      point,
    ),
  );
  await page.mouse.click(...point);
  await page.locator(".preferences").waitFor();
}

async function heldGuard(page, tap, mode, peer) {
  await tap("账本", "极速记一笔", "午餐", "5", "4", "3", "2", "记一笔");
  const guard = page.locator(".saveGuard");
  await guard.waitFor();
  const point = await center(guard);
  await page.mouse.move(...point);
  await page.mouse.down();
  assert(
    await guard.evaluate(
      (el, [x, y]) => document.elementFromPoint(x, y) === el,
      point,
    ),
  );
  if (mode === "background") await background(page);
  if (mode === "peer")
    await peer.evaluate(() =>
      localStorage.setItem("worthit:mask", crypto.randomUUID()),
    );
  await page.mouse.up();
  await page.waitForTimeout(600);
  if (mode !== "normal") await reveal(page);
  await page.waitForTimeout(1500);
  assert.equal(await guard.count(), 0);
  assert.equal(await page.locator(".entry").count(), 1);
  await firstTap(page);
  console.log(mode, "single entry, settings opened on first tap");
}

// Queue the real save behind another connection, then release it after
// the original interaction has ended. Observe even a short-lived shield.
async function delayed(page, tap, mode) {
  const batch = mode === "batch";
  const item = mode === "item";
  if (item || batch) {
    if (batch) await tap("消耗");
    await tap("新增记录");
    await tap(batch ? "消耗品" : "记好物");
    await page.locator('input[name="name"]').fill("合成样品");
    await page.locator('input[name="paid"]').fill("25");
    if (batch) {
      await tap("保存消耗品");
      await page.locator(".batchMain").waitFor();
      await page.locator(".saveGuard").waitFor({ state: "detached" });
    }
  } else {
    await tap(
      "账本",
      "极速记一笔",
      mode === "flow" ? "入账" : "午餐",
      "2",
      "5",
    );
  }
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const store = db.transaction("items", "readwrite").objectStore("items");
    let holding = true;
    const tick = () => {
      if (holding) store.get("delay").onsuccess = tick;
    };
    tick();
    window.releaseWrite = () => {
      holding = false;
      db.close();
    };
    window.guardSeen = false;
    new MutationObserver(() => {
      if (document.querySelector(".saveGuard")) window.guardSeen = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await tap(
    { item: "保存", batch: "已用完", flow: "记入账", quick: "记一笔" }[mode],
  );
  await background(page);
  if (mode === "flow")
    await page.locator("main .payLink").evaluate((el) => el.click());
  await page.evaluate(() => window.releaseWrite());
  if (mode === "flow") {
    await page.getByLabel("税后到手").fill("7");
    await page.keyboard.press("Escape");
    await page.locator(".payPage").waitFor({ state: "detached" });
  }
  if (batch) await button(page, "再来一单").waitFor();
  else {
    await page.locator(".sheet").waitFor({ state: "detached" });
    const saved = page.locator(item ? ".card" : ".entry");
    await saved.first().waitFor();
    assert.equal(await saved.count(), 1);
  }
  assert.equal(await page.evaluate(() => window.guardSeen), false);
  await firstTap(page);
  console.log(mode, "delayed write completed without stale guard");
}
try {
  const url = server.resolvedUrls.local[0];
  for (const motion of ["no-preference", "reduce"]) {
    for (const times of [
      [441, 755, 1005],
      [290, 755, 1005],
      [300, 550, 800, 1050],
      [210, 680, 830],
      [680, 705],
      [750],
    ])
      await saveDock(browser, url, "新增记录", times, motion);
    await saveDock(browser, url, "设置", [441, 755, 1005], motion);
  }
  for (const mode of [
    "normal",
    "peer",
    "background",
    "item",
    "quick",
    "flow",
    "batch",
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    ctx.setDefaultTimeout(4000);
    try {
      const peer = mode === "peer" ? await open(ctx) : null;
      const page = await open(ctx);
      const tap = async (...names) => {
        for (const name of names) await button(page, name).click();
      };
      if (["normal", "peer", "background"].includes(mode))
        await heldGuard(page, tap, mode, peer);
      else await delayed(page, tap, mode);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
