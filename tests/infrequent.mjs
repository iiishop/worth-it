import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
  });
  const url = server.resolvedUrls.local[0];
  const page = await ctx.newPage();
  ctx.setDefaultTimeout(5000);
  const day = (d) => new Date("2026-01-" + d + "T12:00:00+08:00");
  await page.clock.setFixedTime(day(30));
  await page.goto(url);
  await reveal(page);
  await page.evaluate(async () => {
    const request = indexedDB.open("WorthIt");
    await new Promise((resolve) => (request.onsuccess = resolve));
    const db = request.result,
      tx = db.transaction("items", "readwrite");
    tx.objectStore("items").put({
      id: "demo",
      name: "合成耳机",
      purchaseDate: "2026-01-01",
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
      purchasePrice: 29000,
      itemKind: "durable",
      ownerId: "self",
      isReceivedGift: false,
      channel: "线下",
      status: "active",
      categoryId: "digital",
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload();
  const card = page.locator('.card[data-item-id="demo"]');
  const click = (name, p = page) =>
    p.getByRole("button", { name, exact: true }).last().click();
  const summary = (text) =>
    page.locator("section.usage-time").filter({ hasText: text }).waitFor();
  const preview = page.locator("fieldset.usage-time");
  const fill = async (start, end) => {
    await preview
      .locator("input")
      .first()
      .fill("2026-01-" + start);
    if (end)
      await preview
        .locator("input")
        .last()
        .fill("2026-01-" + end);
  };
  const submit = async () => {
    await preview.getByRole("button", { name: "保存", exact: true }).click();
    await preview.waitFor({ state: "detached" });
  };
  assert.match(await card.innerText(), /10\.00/);
  await card.click();
  await summary("有效 29.0 天");
  await click("＋ 补录时段");
  await fill("02", "28");
  await click("完全暂停");
  await submit();
  const rows = page.locator(".usage-row");
  async function reopen() {
    await page.reload();
    await card.click();
  }
  async function restorePartial() {
    await rows.click();
    await fill("10", "12");
    await click("按常用计");
    assert.match(
      await preview.locator("li").innerText(),
      /2026-01-10 至 2026-01-12 · 完全暂停/,
    );
    const [before, after] = (await preview.innerText()).split("修改后");
    assert.match(before, /有效 2\.0 天.*¥145\.00/s);
    assert.match(after, /有效 5\.0 天.*¥58\.00/s);
  }
  await restorePartial();
  await click("取消");
  await reopen();
  await summary("日均 ¥145.00/天");
  await restorePartial();
  await submit();
  await summary("日均 ¥58.00/天");
  await click("撤销时段更改");
  await summary("有效 2.0 天");
  await reopen();
  await summary("有效 2.0 天");
  await restorePartial();
  await submit();
  await reopen();
  await summary("日均 ¥58.00/天");
  assert.deepEqual(
    await rows
      .allTextContents()
      .then((items) => items.map((x) => x.split(" · ")[0])),
    ["2026-01-13 至 2026-01-28", "2026-01-02 至 2026-01-09"],
  );
  for (const days of [21, 29]) {
    await rows.first().click();
    await click("按常用计");
    assert.ok(
      (await preview.innerText())
        .split("修改后")[1]
        .includes("有效 " + days + ".0 天"),
    );
    await submit();
    await summary("有效 " + days + ".0 天");
  }
  await reopen();
  await summary("日均 ¥10.00/天");
  assert.equal(await rows.count(), 0);
  console.log(
    "Partial and full restoration, preview, cancellation, undo and reload passed",
  );

  await click("选起始日");
  await fill("01");
  assert.match((await preview.innerText()).split("修改后")[1], /目标 ¥10.00/);
  await submit();
  await summary("今日权重 0.51");
  await click("返回");
  await card.locator(".corner").getByText("不常用").waitFor();
  await card.click();
  async function override() {
    await click("＋ 补录时段");
    await fill("29", "30");
    await click("完全暂停");
    assert.match(await preview.innerText(), /维持现状约 23 天可达/);
    assert.match(
      await preview.locator("li").innerText(),
      /2026-01-29 至 2026-01-30/,
    );
  }
  await override();
  await click("取消");
  await summary("今日权重 0.51");
  await override();
  await submit();
  await summary("今日权重 0.00");
  await click("撤销时段更改");
  await summary("今日权重 0.51");
  await override();
  await submit();
  await page.reload();
  await card.click();
  await summary("今日权重 0.00");
  assert.match(
    await page.locator(".milestone-heading").innerText(),
    /再过 23 天/,
  );
  await page.clock.setFixedTime(day(31));
  await page.reload();
  await card.click();
  await summary("今日权重 0.50");
  await click("恢复常用");
  await summary("今日权重 1.00");
  await click("转不常用");
  await summary("今日权重 0.97");
  await click("＋ 补录时段");
  await click("快速指数");
  const peer = await ctx.newPage();
  await peer.clock.setFixedTime(day(31));
  await peer.goto(url);
  await peer.locator('.card[data-item-id="demo"]').click();
  await click("恢复常用", peer);
  await page.getByText(/记录或日期已改变/).waitFor();
  assert.equal(await preview.count(), 0);
  await click("返回时段");
  await summary("今日权重 1.00");
  await click("选起始日");
  await fill("01");
  await click("完全暂停");
  await submit();
  await summary("日均 待计算");
  await page.reload();
  assert.match(await card.innerText(), /待计算/);
  console.log(
    "Usage dates, preview, cancel, undo, reload, continuation, recovery, conflict and pause passed",
  );
} finally {
  await browser.close();
  await server.close();
}
