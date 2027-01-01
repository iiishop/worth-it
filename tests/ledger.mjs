import { consumables } from "./consumables.mjs";
import { ledgerTrace } from "./ledgerTrace.mjs";
import { reveal } from "./reveal.mjs";
import { recurringRecovery } from "./recurringRecovery.mjs";
import { dock } from "./dock.mjs";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { priceWindows } from "./priceWindows.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch();
try {
  const trace = await browser.newPage({
    viewport: { width: 412, height: 892 },
    hasTouch: true,
    isMobile: true,
    timezoneId: "Asia/Shanghai",
  });
  await trace.goto(url);
  const batches = await browser.newPage({
    viewport: { width: 412, height: 892 }, hasTouch: true, isMobile: true,
  });
  await batches.goto(url);
  await consumables(batches);
  await batches.close();
  await ledgerTrace(trace);
  await trace.close();
  await recurringRecovery(browser, url);
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
      reducedMotion: width === 360 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(3500);
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const click = (name) => button(name).click();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    await reveal(page);
    const add = button("新增记录");
    await add.waitFor();
    await dock(page);
    const shot = async (name) => {
      await page.waitForTimeout(320);
      const overflow = await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(".sheet,.body,.detail"),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className),
      );
      assert.deepEqual(overflow, [], name);
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
        });
    };
    const box = await add.boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 35, box.y + 20);
    await page.mouse.up();
    assert.equal(await page.locator(".sheet").count(), 0);
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.waitForTimeout(470);
    await page.mouse.up();
    await button("午餐").waitFor();
    assert.equal(await page.locator(".createMenu").count(), 0);
    assert.equal(await page.locator(".editorHeader").count(), 0);
    await click("午餐");
    for (const k of ["1", "8", "+", "5"]) await click(k);
    await shot("quick");
    await button("记一笔").evaluate((el) => {
      el.click();
      el.click();
    });
    await button("撤销").waitFor();
    const stored = () =>
      page.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("WorthIt");
          req.onsuccess = () => resolve(req.result);
        });
        const req = db.transaction("items").objectStore("items").getAll();
        return new Promise((resolve) => {
          req.onsuccess = () => {
            db.close();
            resolve(req.result.map((r) => [r.id, r.purchasePrice]));
          };
        });
      });
    const first = await stored();
    assert.deepEqual(
      first.map((r) => r[1]),
      [2300],
    );
    await click("账本");
    await click("极速记一笔");
    await click("午餐");
    await click("9");
    await click("记一笔");
    await page
      .getByText(/午餐.*9.00/)
      .first()
      .waitFor();
    await click("撤销");
    await page.waitForFunction(
      () => document.querySelectorAll(".entry").length === 1,
    );
    assert.deepEqual(await stored(), first);
    await shot("timeline");
    await click("统计");
    await click("总账视角");
    await page.locator(".startup-row").filter({hasText:"日常消费"}).click();
    await page.locator(".living").getByText("午餐").first().waitFor();
    await shot("living");
    await click("返回总账");
    if (!process.env.FOCUS) {
      await click("物品");
      await click("消耗");
      await click("新增记录");
      await click("消耗品");
      const field = (n) =>
        page.locator(".sheet:not([inert]) input[name=" + n + "]");
      await field("name").fill("合成洗手液");
      await field("paid").fill("20");
      await click("保存消耗品");
      await page.locator(".batchMain").waitFor();
      await shot("cycle");
      await click("已用完");
      await button("再来一单").waitFor();
      await click("撤销");
      await button("已用完").waitFor();
      await click("已用完");
      await click("再来一单");
      await page.waitForFunction(
        () => document.querySelectorAll(".batchMain").length === 2,
      );
      await click("撤销");
      await page.waitForFunction(
        () => document.querySelectorAll(".batchMain").length === 1,
      );
      await button("再来一单").waitFor();
      await page.reload();
      await reveal(page);
      await click("好物");
      assert.equal(await page.locator(".card").count(), 0);
      await click("新增记录");
      await click("记好物");
      await field("name").fill("合成礼物");
      await field("paid").fill("100");
      await page.getByRole("switch", { name: "收到的礼物" }).click();
      assert.equal(await field("paid").inputValue(), "0.00");
      await page.getByLabel("谁送的").fill("朋友");
      await page.locator(".extra summary").click();
      await field("current").fill("199");
      await click("保存");
      await page.locator(".card .gift").waitFor();
      await click("设置");
      await click("浅色");
      await click("物品");
      await click("账本");
      await shot("light-timeline");
      await click("极速记一笔");
      await click("早餐");
      await click("0");
      await page.addStyleTag({ content: "html{font-size:200%!important}" });
      await shot("large-quick");
      await click("收起");
      await click("继续记一笔");
      await button("记一笔").waitFor();
      assert.equal(await button("记一笔").isEnabled(), true);
      await click("放弃草稿");
      await click("统计");
      await click("总账视角");
      await shot("large-living");
      await page.reload();
      await reveal(page);
      await click("设置");
      await click("本地备份");
      async function backup() {
        const download = page.waitForEvent("download");
        await click("导出 JSON");
        return JSON.parse(
          await readFile(await (await download).path(), "utf8"),
        );
      }
      const original = await backup();
      assert.deepEqual(original.items.map((i) => i.itemKind).sort(), [
        "consumable",
        "durable",
        "instant",
      ]);
      const legacy = {
        id: "old",
        categoryId: "other",
        status: "active",
        channel: "其他",
        name: "旧物",
        purchasePrice: 1234,
        purchaseDate: "2026-01-01",
        createdAt: 1,
        updatedAt: 1,
      };
      const { categories, settings, owners, exportedAt } = original;
      const {
        accounts,
        pots,
        potBalances,
        transfers,
        adjustments,
        pools,
        engine,
        ...v5
      } = original;
      const { cashFlows, holdings, netWorthSnapshots, fxCache, ...old } = v5;
      for (const version of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        const snapshot =
          version === 5
            ? { ...v5, version }
            : version >= 8
              ? { ...original, version }
              : version === 7
                ? {
                    ...v5,
                    engine,
                    accounts,
                    pots,
                    potBalances,
                    transfers,
                    adjustments,
                    version,
                  }
                : version === 6
                  ? { ...v5, engine, version }
                  : version === 4
                    ? {
                        ...old,
                        version,
                        items: old.items.map(
                          ({ currency, baseCurrency, fxRateToBase, ...row }) =>
                            row,
                        ),
                      }
                    : {
                        version,
                        settings,
                        categories,
                        exportedAt: version > 1 ? exportedAt : undefined,
                        owners: version === 3 ? owners : undefined,
                        items: [
                          version === 3
                            ? { ...legacy, ownerId: "partner", tags: ["纪念"] }
                            : legacy,
                        ],
                      };
        await page.locator(".preferences input[type=file]").setInputFiles({
          name: "same.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(snapshot)),
        });
        await click("确认替换本机数据");
        await reveal(page);
        await page.locator(".sheet").waitFor({ state: "detached" });
        const restored = await backup();
        assert.equal(restored.version, 9);
        if (version >= 4) assert.deepEqual(restored.items, original.items);
        else {
          assert.equal(restored.items[0].itemKind, "durable");
          assert.equal(
            restored.items[0].ownerId,
            version === 3 ? "partner" : "self",
          );
        }
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log("ledger", width);
    if (process.env.FOCUS) break;
  }
  if (process.env.FOCUS) await priceWindows(browser, url);
} finally {
  await browser.close();
  server.httpServer.close();
}
