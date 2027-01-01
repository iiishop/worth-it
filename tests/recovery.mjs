import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";
export async function recovery(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  context.setDefaultTimeout(4000);
  try {
    const a = await context.newPage(),
      b = await context.newPage();
    const button = (p, name) =>
      p.getByRole("button", { name, exact: true }).last();
    const click = (p, name) => button(p, name).click();
    const load = (buffer) =>
      a.locator(".preferences input[type=file]").setInputFiles({
        name: "same.json",
        mimeType: "application/json",
        buffer,
      });
    const backup = async (p) => {
      const waiting = p.waitForEvent("download");
      await click(p, "导出 JSON");
      return JSON.parse(await readFile(await (await waiting).path(), "utf8"));
    };
    await a.goto(url);
    await reveal(a);
    await click(a, "设置");
    await click(a, "本地备份");
    const file = await backup(a);
    const original = "Alpha🪴",
      replacement = "Bravo🌿";
    file.categories.push({
      name: original,
      id: "plant",
      icon: "home",
      color: "home",
      order: 7,
      builtin: false,
    });
    const bad = Buffer.from(JSON.stringify(file));
    bad[bad.indexOf("Alpha")] = 255;
    await load(bad);
    await a
      .locator(".feedback,.inlineError,.sheet b")
      .filter({ hasText: /无法恢复|same.json/ })
      .first()
      .waitFor();
    const invalid = await button(a, "确认替换本机数据").isVisible();
    if (invalid) await click(a, "取消");
    assert.equal((await backup(a)).categories.length, 7);
    const results = [];
    for (const withItems of [false, true]) {
      if (withItems)
        file.items.push({
          name: "台灯💡",
          id: "lamp",
          categoryId: "plant",
          purchaseDate: "2025-01-01",
          currency: "CNY",
          baseCurrency: "CNY",
          fxRateToBase: "1",
          purchasePrice: 32000,
          channel: "官网",
          status: "active",
          itemKind: "durable",
          isReceivedGift: false,
          ownerId: "self",
          tags: [],
          createdAt: 1,
          updatedAt: 1,
        });
      await load(Buffer.from(JSON.stringify(file)));
      await click(a, "确认替换本机数据");
      await reveal(a);
      await click(a, "返回设置");
      await click(a, "归属与分类");
      await button(a, original).waitFor();
      await b.goto(url);
      await reveal(b);
      await click(b, "设置");
      await click(b, "归属与分类");
      await click(a, "删除" + original);
      await click(b, original);
      await b.getByLabel("分类名称").fill(replacement);
      await click(b, "保存分类");
      await button(b, replacement).waitFor();
      await click(b, "返回设置");
      await click(b, "本地备份");
      assert.ok(
        (await backup(b)).categories.some((c) => c.name === replacement),
      );
      await click(a, withItems ? "移入其他并删除" : "删除分类");
      await a
        .locator(".feedback,.inlineError")
        .filter({ hasText: /分类已删除|已变化/ })
        .first()
        .waitFor();
      const saved = await backup(b);
      results.push(
        saved.categories.some((c) => c.name === replacement) &&
          (!withItems || saved.items[0].categoryId === "plant"),
      );
      if (await button(a, "取消").isVisible()) await click(a, "取消");
      await click(a, "返回设置");
      await click(a, "本地备份");
    }
    console.log(
      "invalid UTF-8 rejected, stale empty / populated category preserved",
      !invalid,
      ...results,
    );
    assert.deepEqual([!invalid, ...results], [true, true, true]);
  } finally {
    await context.close();
  }
}
if (import.meta.main) {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  const browser = await chromium.launch();
  try {
    await recovery(browser, server.resolvedUrls.local[0]);
  } finally {
    await browser.close();
    await server.close();
  }
}
