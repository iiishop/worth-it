import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

export async function preferences(browser, url) {
  const errors = [];
  async function open(width, height) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (r) =>
      new URL(r.request().url()).hostname === "127.0.0.1"
        ? r.continue()
        : r.abort(),
    );
    await page.goto(url);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const tap = async (...names) => {
      for (const name of names) await button(name).tap();
    };
    async function download(name = "导出 JSON") {
      const waiting = page.waitForEvent("download");
      await tap(name);
      return readFile(await (await waiting).path());
    }
    async function pick(buffer) {
      const waiting = page.waitForEvent("filechooser");
      await tap("导入恢复");
      await (
        await waiting
      ).setFiles({ name: "same.json", mimeType: "application/json", buffer });
    }
    return { page, button, tap, download, pick };
  }
  const { page, button, tap, download, pick } = await open(412, 892);
  await tap("新增记录", "记好物");
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").fillRect(10, 10, 80, 80);
    return canvas.toDataURL().split(",")[1];
  });
  await page.getByLabel("从相册选图").setInputFiles({
    name: "test.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  });
  await page.locator(".preview img").waitFor();
  await page.locator("input[name=name]").fill("合成耳机");
  await page.locator("input[name=paid]").fill("23");
  await tap("保存");
  await page.locator(".card img").waitFor();
  await tap("财务", "卡包与账户");
  await page.getByLabel("账户名称", { exact: true }).fill("合成卡");
  await page.getByLabel("初始余额", { exact: true }).fill("730");
  await tap("保存", "收回卡片", "返回", "设置");
  assert.equal(await page.locator(".preferences form").count(), 0);
  for (const name of [
    "手感与卡面",
    "归属与分类",
    "本地备份",
    "视觉服务",
    "关于、隐私与更新",
  ]) {
    assert.ok(
      await button(name).evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          document.querySelector(".dock").getBoundingClientRect().top,
      ),
      name,
    );
    await tap(name);
    await page.keyboard.press("Escape");
    await button(name).waitFor();
    assert.ok(
      await button(name).evaluate((el) => document.activeElement === el),
    );
  }
  await tap("跟随系统");
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.locator('html[data-theme="' + colorScheme + '"]').waitFor();
    assert.equal(
      await page.locator(".preferences .between small").first().innerText(),
      colorScheme === "dark" ? "当前暗色" : "当前浅色",
    );
  }
  await tap("浅色", "视觉服务");
  const field = (name) => page.getByLabel(name, { exact: true });
  for (const [name, value] of [
    ["服务地址", "https://example.org/v1"],
    ["模型", "fixture"],
    ["API 密钥", "synthetic-only"],
  ]) {
    await field(name).click();
    await field(name).fill(value);
  }
  await tap("保存视觉配置", "更换视觉服务", "取消修改", "返回设置");
  assert.match(await button("视觉服务").innerText(), /已配置/);
  await tap("本地备份");
  await page.getByText(/明文 JSON/).waitFor();
  const file = await download();
  assert.doesNotMatch(file.toString(), /synthetic-only|example\.org/);
  const expected = JSON.parse(file);
  assert.equal(expected.items.length, 1);
  assert.match(expected.items[0].imageDataUrl, /^data:image/);
  assert.equal(expected.accounts.length, 1);
  assert.equal(expected.potBalances[0].balanceCents, 73000);
  assert.equal(expected.settings.themeMode, "light");
  await pick(Buffer.from("{"));
  await page.getByText(/无法恢复/).waitFor();
  const y = await page.evaluate(() => scrollY);
  await pick(file);
  await button("确认替换本机数据").waitFor();
  await tap("取消");
  assert.equal(await page.evaluate(() => scrollY), y);
  assert.deepEqual(JSON.parse(await download()).items, expected.items);
  await tap("返回设置", "视觉服务", "清除视觉配置", "返回设置");
  assert.match(await button("视觉服务").innerText(), /未配置/);
  const target = await open(390, 844);
  await target.tap("设置", "本地备份");
  await target.pick(file);
  await target.page.getByText(/将覆盖本机/).waitFor();
  assert.equal(JSON.parse(await target.download("先备份")).items.length, 0);
  await target.tap("确认替换本机数据", "已恢复 1 件物品 · 查看物品库");
  await target.page.reload();
  await target.page.waitForFunction(
    () => document.querySelector(".card img")?.naturalWidth,
  );
  await target.tap("设置", "本地备份");
  const actual = JSON.parse(await target.download());
  for (const key of [
    "items",
    "accounts",
    "pots",
    "potBalances",
    "cashFlows",
    "settings",
  ])
    assert.deepEqual(actual[key], expected[key], key);
  assert.equal(
    await target.page.evaluate(() => localStorage.getItem("worthit.vision.v1")),
    null,
  );
  assert.deepEqual(errors, []);
  console.log("Settings, return, vision and isolated backup round trip passed");
  await page.close();
  await target.page.close();
}
if (import.meta.main) {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  const browser = await chromium.launch();
  try {
    await preferences(browser, server.resolvedUrls.local[0]);
  } finally {
    await browser.close();
    await server.close();
  }
}
