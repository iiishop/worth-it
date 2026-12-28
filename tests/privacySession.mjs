import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, background, pickWhileLocked } from "./reveal.mjs";
import { installMarketBridge } from "./marketBridge.mjs";

async function delayedProtection(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await installMarketBridge(page);
  await page.goto(server.resolvedUrls.local[0]);
  await page.evaluate(() => {
    const original = window.Capacitor.nativePromise;
    window.Capacitor.nativePromise = (plugin, method, options) => {
      if (plugin === "ScreenPrivacy" && method === "protect")
        return new Promise((resolve) => (window.allowReveal = resolve));
      return original(plugin, method, options);
    };
  });
  await reveal(page);
  await page.waitForFunction(() => !!window.allowReveal);
  await locked(page);
  await nativeLock(page);
  await page.evaluate(() => window.allowReveal());
  await page.waitForFunction(() => document.readyState === "complete");
  await locked(page);
  await page.close();
}

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const button = (p, name) => p.getByRole("button", { name, exact: true }).last();
async function nativeLock(page) {
  // Android can lose focus while visibilityState is still visible. The
  // acknowledgement must follow DOM redaction in the same JS call.
  const state = await page.evaluate(() => {
    const acknowledged = !window.dispatchEvent(
      new Event("worthit:shield", { cancelable: true }),
    );
    return {
      acknowledged,
      visible: !document.hidden,
      exposed: /5432|合成耳机|¥/.test(document.body.innerHTML),
    };
  });
  assert.deepEqual(state, { acknowledged: true, visible: true, exposed: false });
}
const open = async (ctx) => {
  const page = await ctx.newPage();
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  return page;
};
async function locked(page) {
  await page.getByText("金额已隐藏").waitFor();
  for (const contents of [
    await page.locator("body").innerHTML(),
    await page.locator("body").ariaSnapshot(),
  ])
    assert.doesNotMatch(contents, /合成耳机|5432|¥|same.json/);
  assert.equal(
    await page.locator(".sheet,.layer,input:not([type=file])").count(),
    0,
  );
}
async function drafts(ctx, quick) {
  const peer = await open(ctx),
    page = await open(ctx);
  const field = (k) =>
    page.locator('.sheet:not([inert]) input[name="' + k + '"]');
  const tap = async (...names) => {
    for (const name of names) await button(page, name).click();
  };
  if (quick) await tap("账本", "极速记一笔", "午餐", "5", "4", "3", "2");
  else {
    await tap("新增记录");
    await tap("记好物");
    await field("name").fill("合成耳机");
    await field("paid").fill("5432.10");
  }
  const values = async () =>
    quick
      ? [await button(page, "清空金额").textContent()]
      : [await field("name").inputValue(), await field("paid").inputValue()];
  const initial = await values();
  assert.deepEqual(initial, quick ? ["5432"] : ["合成耳机", "5432.10"]);
  for (const lock of [
    () => nativeLock(page),
    () => background(page),
    () => button(peer, "隐藏薪资").click(),
  ]) {
    await lock();
    await locked(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("7");
    await reveal(page);
    assert.deepEqual(await values(), initial);
  }
  await page.close();
  await peer.close();
}

async function restore(ctx) {
  const a = await open(ctx),
    b = await open(ctx);
  await button(a, "设置").click();
  const download = a.waitForEvent("download");
  await button(a, "导出 JSON").click();
  const file = {
    name: "same.json",
    mimeType: "application/json",
    buffer: await readFile(await (await download).path()),
  };
  await button(b, "新增记录").click();
  await button(b, "记好物").click();
  await b.locator("input[name=name]").fill("合成耳机");
  const waiting = b.waitForEvent("filechooser");
  await button(b, "封面操作").click();
  const pending = await waiting;
  await background(b);
  await locked(b);
  const input = a.locator(".preferences input[type=file]");
  const old = await input.elementHandle();
  await old.evaluate((el) => el.dispatchEvent(new Event("cancel")));
  await a.waitForFunction((el) => !el.isConnected, old);
  // An invalid read resolves only after the same name is selected again.
  await a.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = original;
      return new Promise((resolve) => {
        window.finishOld = () => resolve(new ArrayBuffer(0));
      });
    };
  });
  await input.setInputFiles({ ...file, buffer: Buffer.from("invalid") });
  await a.getByText("正在校验备份…").waitFor();
  await button(a, "取消").click();
  await pickWhileLocked(a, input, file);
  const confirm = button(a, "确认替换本机数据");
  await confirm.waitFor();
  await a.evaluate(() => {
    window.finishOld();
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  assert(await confirm.isVisible());
  assert.match(await a.locator("body").innerText(), /same.json/);
  await button(a, "取消").click();
  await input.setInputFiles(file);
  await confirm.waitFor();
  await confirm.click();
  await locked(a);
  await b.waitForFunction((el) => !el.isConnected, pending.element());
  await reveal(b);
  await button(b, "新增记录").click();
  await button(b, "记好物").click();
  assert.equal(await b.locator("input[name=name]").inputValue(), "");
  await reveal(a);
  assert.equal(await confirm.count(), 0);
}

try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  ctx.setDefaultTimeout(5000);
  await delayedProtection(browser);
  await drafts(ctx, false);
  await drafts(ctx, true);
  const salary = await open(ctx);
  await button(salary, "账本").click();
  await salary.locator(".payLink:visible").first().click();
  const amount = salary.getByLabel("税后到手", { exact: true });
  await amount.fill("5432");
  await nativeLock(salary);
  await nativeLock(salary);
  await salary.getByText("薪资已隐藏").waitFor();
  await button(salary, "显示薪资").click();
  assert.equal(await amount.inputValue(), "5432");
  await salary.close();
  await restore(ctx);
  console.log(
    "Foreground and peer locks, picker cancellation, same-name retry and restore passed",
  );
} finally {
  await browser.close();
  await server.close();
}
