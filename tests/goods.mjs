import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { seedGallery } from "./seedGallery.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  const options = {
    isMobile: true,
    hasTouch: true,
    viewport: { width: 412, height: 860 },
    deviceScaleFactor: 2,
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  };
  await fromInsights(await browser.newPage(options));
  await firstGoods(await browser.newPage(options));
  const page = await browser.newPage(options);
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

async function fromInsights(page) {
  page.setDefaultTimeout(5000);
  const tap = (name) => page.getByRole("button", { name, exact: true }).tap();
  const scope = page.locator(".insights:visible .scopeLine");
  const name = page.locator('.layer:not([inert]) input[name="name"]');
  const paid = page.locator('.layer:not([inert]) input[name="paid"]');
  await page.goto(server.resolvedUrls.local[0]);
  await tap("统计");
  await tap("统计筛选");
  await tap("全部时间");
  await tap("应用");
  const before = await scope.innerText();
  assert.match(before, /全部时间 .* 0 件/);
  await tap("去记一物");
  await tap("关闭");
  assert.equal(await scope.innerText(), before);
  await tap("查看总账");
  await tap("好物视角");

  // A different library section must not choose the editor or its draft key.
  await tap("物品");
  await tap("消耗");
  await tap("统计");
  await tap("去记一物");
  await name.fill("测试耳机");
  await paid.fill("128");
  await tap("关闭");
  assert.equal(await scope.innerText(), before);
  await tap("去记一物");
  assert.equal(await name.inputValue(), "测试耳机");
  assert.equal(await paid.inputValue(), "128");
  await tap("保存");
  await tap("查看");
  await tap("返回");
  assert.equal(await scope.innerText(), before.replace("0 件", "1 件"));
  await page.reload();
  const cards = page.locator(".goods .card");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /测试耳机/);
  await page.close();
}

async function firstGoods(page) {
  page.setDefaultTimeout(5000);
  const tap = (name) =>
    page.getByRole("button", { name, exact: true }).last().tap();
  const cards = page.locator(".card");
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".empty").waitFor();
  const first = page.getByRole("button", { name: "记下第一件好物" });
  assert.equal(await first.count(), 1);
  await tap("搜索物品");
  await page.getByRole("searchbox").fill("未入库");
  await page.keyboard.press("Enter");
  assert.equal(await first.count(), 0);
  await tap("清除筛选");
  await tap("消耗");
  assert.equal(await first.count(), 0);
  await tap("好物");
  await first.tap();
  const name = page.locator('.layer:not([inert]) input[name="name"]');
  const paid = page.locator('.layer:not([inert]) input[name="paid"]');
  await name.fill("耳机A17");
  await paid.fill("180");
  await tap("关闭");
  await tap("继续填写好物");
  assert.equal(await paid.inputValue(), "180");
  assert.equal(await name.inputValue(), "耳机A17");
  // The first interactive list after the editor closes must already have the card.
  await page.evaluate(() => {
    const main = document.querySelector("main");
    window.firstList = undefined;
    const observer = new MutationObserver(() => {
      if (main.inert) return;
      observer.disconnect();
      window.firstList = main.querySelectorAll(".goods .card").length;
    });
    observer.observe(main, { attributes: true, attributeFilter: ["inert"] });
  });
  await tap("保存");
  await cards.first().waitFor();
  assert.equal(await page.evaluate(() => window.firstList), 1);
  const search = async (text) => {
    await tap("搜索物品");
    const box = page.getByRole("searchbox");
    await box.fill(text);
    await box.press("Enter");
  };
  await search("耳机A17");
  assert.equal(await page.getByText("耳机A17", { exact: true }).count(), 2);
  await cards.first().tap();
  await tap("编辑");
  await paid.fill("150");
  await name.fill("头戴式");
  await tap("保存");
  await tap("返回");
  assert.equal(await cards.count(), 0);
  await page.getByText(/不在当前筛选中/).waitFor();
  assert.equal(await first.count(), 0);
  await tap("清除筛选");
  await page.reload();
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  await cards.first().tap();
  await tap("编辑");
  assert.equal(await paid.inputValue(), "150.00");
  await tap("关闭");
  await tap("返回");
  await page.close();
}
