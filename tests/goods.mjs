import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { seedGallery } from "./seedGallery.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 412, height: 860 },
    deviceScaleFactor: 2,
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const tap = (name) =>
    page.getByRole("button", { name, exact: true }).last().tap();
  const cards = page.locator(".card");
  const ids = () =>
    cards.evaluateAll((rows) => rows.map((el) => el.dataset.itemId));
  const amounts = () => page.locator(".overview .sr-only").allTextContents();
  await page.clock.setFixedTime(new Date("2026-05-09T16:05Z"));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".overview").waitFor();
  assert.equal(await page.locator(".goodsShare").count(), 0);
  await tap("设置");
  await tap("浅色");
  await tap("物品");
  await seedGallery(page);
  assert.equal(await page.locator(".addedToday").isDisabled(), true);
  await page.evaluate(async () => {
    const r = indexedDB.open("WorthIt");
    await new Promise((resolve) => (r.onsuccess = resolve));
    const tx = r.result.transaction("items", "readwrite");
    const store = tx.objectStore("items");
    const rows = store.getAll();
    rows.onsuccess = () => {
      for (const row of rows.result) {
        row.createdAt =
          Date.now() - (row.id === "2" ? 360000 : 60000) + Number(row.id);
        row.updatedAt = row.createdAt;
        if (row.id === "0") row.purchaseDate = "2026-05-08";
        if (row.id === "5") row.createdAt = row.updatedAt = 1;
        store.put(row);
      }
    };
    await new Promise((resolve) => (tx.oncomplete = resolve));
    r.result.close();
  });
  await page.reload();
  await cards.nth(5).waitFor();
  assert.deepEqual(await amounts(), ["¥24.00", "¥10.00", "¥6.00"]);
  assert.match(await page.locator(".addedToday").innerText(), /今天新添 2 件/);
  await page.getByRole("img", { name: "新添占比 60%，其余 40%" }).waitFor();
  assert.deepEqual(await ids(), ["4", "3", "1", "0", "2", "5"]);
  assert.deepEqual(
    await page
      .locator(".card:has(.cardGift)")
      .evaluateAll((rows) => rows.map((el) => el.dataset.itemId)),
    ["1", "5"],
  );
  await tap("隐藏好物金额");
  assert.deepEqual(await amounts(), []);
  assert.doesNotMatch((await cards.allTextContents()).join(""), /¥/);
  assert.equal(await page.locator(".card[aria-label*='¥']").count(), 0);
  await tap("显示好物金额");
  assert.deepEqual(await amounts(), ["¥24.00", "¥10.00", "¥6.00"]);
  await page.locator(".addedToday").tap();
  assert.deepEqual(await ids(), ["1", "0"]);
  await cards.first().tap();
  await page.locator('.detail[data-detail-id="1"]').waitFor();
  await tap("返回");
  assert.deepEqual(await ids(), ["1", "0"]);
  await tap("清除");
  await page.getByLabel("好物排序").selectOption("purchase");
  assert.equal((await ids()).at(-1), "0");
  await page.getByLabel("好物排序").selectOption("price");
  assert.equal((await ids())[0], "4");
  await tap("全部好物");
  assert.equal(
    await page
      .getByRole("button", { name: "总价最高" })
      .getAttribute("aria-pressed"),
    "true",
  );
  await tap("送女朋友");
  await tap("日均最低");
  await tap("应用");
  assert.deepEqual(await ids(), ["1"]);
  assert.deepEqual(await amounts(), ["¥4.00", "¥4.00", "¥4.00"]);
  assert.equal(await page.getByLabel("好物排序").inputValue(), "daily");
  await tap("筛选与排序");
  await tap("重置");
  await tap("应用");
  assert.equal(await page.getByLabel("好物排序").inputValue(), "new");
  await tap("新增记录");
  await page.getByRole("dialog", { name: "新增记录" }).waitFor();
  await tap("取消");
  const plus = page.locator(".dock .add");
  const box = await plus.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await page.locator(".pad").waitFor();
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  assert.equal(await page.getByRole("dialog", { name: "新增记录" }).count(), 0);
  console.log(
    "Goods totals, local midnight, masking, drill-down, filters, ordering and + passed",
  );
} finally {
  await browser.close();
  await server.close();
}
