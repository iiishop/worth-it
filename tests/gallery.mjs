import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });

const browser = await chromium.launch();
const page = await browser.newPage({
  isMobile: true,
  hasTouch: true,
  reducedMotion: "reduce",
  viewport: { width: 412, height: 915 },
});
page.setDefaultTimeout(5000);
const card = page.locator(".card");
async function seed(size = 6) {
  await page.evaluate(async (size) => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    // A decoded landscape cover and missing covers share the same slot.
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 240;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#233258";
    ctx.fillRect(0, 0, 400, 240);
    ctx.strokeStyle = "#bed4ff";
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(200, 123, 78, Math.PI, 2 * Math.PI);
    ctx.stroke();
    ctx.fillStyle = "#99b5ff";
    for (const x of [113, 247]) {
      ctx.beginPath();
      ctx.roundRect(x, 114, 40, 80, 16);
      ctx.fill();
    }
    const tx = db.transaction("items", "readwrite");
    for (const [i, name] of [
      "极简相机",
      "满载全字段耳机",
      "无图通勤包",
      "退役键盘",
      "手表",
      "台灯",
      ...Array.from({ length: size - 6 }, (_, i) => "样品 " + i),
    ].entries()) {
      tx.objectStore("items").put({
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
        id: String(i),
        name,
        categoryId: i ? "home" : "digital",
        purchasePrice: i === 4 ? 800 : i === 5 ? 0 : 400,
        purchaseDate: new Date().toLocaleDateString("sv-SE"),
        channel: "官网",
        ...(i === 3
          ? { retiredDate: new Date().toLocaleDateString("sv-SE") }
          : {}),
        status: i === 3 ? "retired" : i === 4 ? "sold" : "active",
        ...(i === 4
          ? {
              soldDate: new Date().toLocaleDateString("sv-SE"),
              resalePrice: 1000,
            }
          : {}),
        itemKind: "durable",
        isReceivedGift: i === 5,
        ...(i === 5 ? { giftFrom: "家人" } : {}),
        ownerId: i === 1 ? "partner" : "self",
        tags: [],
        createdAt: 1,
        updatedAt: 1,
        ...(i === 1
          ? {
              imageDataUrl: canvas.toDataURL(),
              currentPrice: 116000,
              tags: ["一", "二", "三", "四", "五"],
              note: "备注示例",
              sourceUrl: "https://example.invalid/",
            }
          : {}),
      });
    }
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, size);
  await page.reload();
  await card.nth(5).waitFor();
}
async function measure() {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  return page.evaluate(() => {
    const dock = document.querySelector(".dock").getBoundingClientRect().top;
    const boxes = [...document.querySelectorAll(".card")].map((e) =>
      e.getBoundingClientRect(),
    );
    return {
      dock,
      heights: boxes.map((b) => b.height),
      bottom: boxes.at(-1).bottom,
      visible: boxes.filter((b) => b.bottom <= dock).length,
      cols: new Set(boxes.map((b) => b.left)).size,
    };
  });
}
try {
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".dock").waitFor();
  await seed();
  const wide = await measure();
  await page.setViewportSize({ width: 320, height: 680 });
  const editPrice = async (value) => {
    const tap = (name) =>
      page.getByRole("button", { name, exact: true }).last().tap();
    await card.first().tap();
    await tap("编辑");
    await page.locator('input[name="paid"]').fill(value);
    await tap("保存");
    await page.locator(".editorHeader").waitFor({ state: "detached" });
    await tap("返回");
    await page.locator(".detail").waitFor({ state: "detached" });
  };
  await editPrice("999999999.99");
  const narrow = await measure();
  assert.equal(
    await card.first().locator(".cardMetric").textContent(),
    "¥999999999.99/天",
  );
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.locator(".gridlist[data-single]").waitFor();
  await page.waitForTimeout(100);
  assert.ok(
    await card.first().evaluate((el) => {
      const m = el.querySelector(".cardMetric").getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return m.left >= box.left && m.right <= box.right;
    }),
  );
  await card.first().tap();
  await page.getByRole("button", { name: "编辑", exact: true }).tap();
  const savedPaid = page.locator('input[name="paid"]');
  assert.equal(await savedPaid.inputValue(), "999999999.99");
  assert.ok(
    await savedPaid.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && !el.scrollLeft,
    ),
  );
  await page.getByRole("button", { name: "关闭", exact: true }).last().tap();
  await page.locator(".editorHeader").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "返回", exact: true }).last().tap();
  await page.locator(".detail").waitFor({ state: "detached" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
  await editPrice("4");
  assert.equal(
    await card.first().locator(".cardMetric").textContent(),
    "¥4.00/天",
  );
  assert.equal(
    await card.nth(4).locator(".cardMetric").textContent(),
    "−¥2.00/天",
  );
  assert.equal(await card.nth(5).locator(".corner").textContent(), "受赠");
  const restored = await measure();
  console.log({ wide, narrow, restored });
  assert.equal(wide.visible, 6);
  assert.equal(narrow.cols, 1);
  assert.equal(restored.cols, 2);
  assert.deepEqual(narrow.heights, Array(6).fill(162));
  const btn = (name) => page.getByRole("button", { name, exact: true }).last();
  const tap = (name) => btn(name).tap();
  await tap("搜索物品");
  const search = page.getByRole("searchbox");
  await search.fill("极简");
  await search.press("Enter");
  assert.equal(await card.count(), 1);
  assert.match(await page.locator(".overview").innerText(), /1 件/);
  await page.locator(".summaryLine button").tap();
  await page.route("https://example.invalid/**", (r) =>
    r.fulfill({ status: 403 }),
  );
  await page.reload();
  await card.nth(5).waitFor();
  await card.first().click({ button: "right" });
  await btn("查看物品详情").waitFor();
  await tap("完成");
  assert.equal(await page.locator(".detail").count(), 0);
  await page.reload();
  await card.nth(5).waitFor();
  const widths = [320, 360, 390, 412];
  for (const width of widths)
    for (const theme of ["dark", "light"])
      for (const scale of [100, 200]) {
        const height = { 320: 680, 360: 780, 390: 844, 412: 915 }[width];
        await page.setViewportSize({ width, height });
        await page.evaluate(
          ({ theme, scale }) => {
            const root = document.documentElement;
            root.dataset.theme = theme;
            root.style.fontSize = scale + "%";
            scrollTo(0, 0);
          },
          { theme, scale },
        );
        const shot = async (name) => {
          await page.waitForTimeout(180);
          const overflow = await page.evaluate(() =>
            [
              document.documentElement,
              ...document.querySelectorAll(".sheet,.detail,.body"),
            ]
              .filter((e) => e.scrollWidth > e.clientWidth + 1)
              .map((e) => e.className || "root"),
          );
          if (process.env.SCREENSHOTS)
            await page.screenshot({
              path:
                process.env.SCREENSHOTS +
                "/" +
                width +
                "-" +
                theme +
                "-" +
                scale +
                "-" +
                name +
                ".png",
            });
          assert.deepEqual(overflow, [], [width, scale, name].join(" "));
        };
        const box = await measure();
        console.log(width, theme, scale, JSON.stringify(box));
        await card
          .nth(1)
          .locator("img")
          .evaluate((img) => img.decode());
        await shot("home");
        assert.equal(box.cols, scale === 200 ? 1 : 2);
        assert.deepEqual(box.heights, Array(6).fill(scale === 200 ? 162 : 190));
        if (scale === 100) assert.equal(box.visible, width === 412 ? 6 : 4);
        assert.ok(
          await card.evaluateAll((cards) =>
            cards.every((c) => {
              const rect = (s) => c.querySelector(s).getBoundingClientRect();
              const m = rect(".cardMetric"),
                b = rect(".cardFace"),
                p = rect(".cardPhoto");
              return (
                m.bottom <= b.bottom &&
                m.left >= b.left &&
                m.right <= b.right &&
                m.top >= rect(".cardSub").bottom - 1 &&
                c.querySelectorAll(".corner").length <= 1 &&
                Math.abs(p.width / p.height - (b.height === 190 ? 5 / 3 : 1)) <
                  0.01
              );
            }),
          ),
        );
        await card.nth(1).tap();
        await page.locator('.detail[data-detail-id="1"]').waitFor();
        await shot("detail");
        for (const sel of [".detail", '.card[data-item-id="1"]'])
          assert.deepEqual(
            await page
              .locator(sel)
              .evaluate((el) =>
                [el, ...el.querySelectorAll("[data-anchor]")]
                  .map((e) => e.dataset.anchor)
                  .filter(Boolean),
              ),
            ["surface", "photo", "title", "metric"],
          );
        assert.equal(await page.locator(".detail .tagPanel small").count(), 5);
        await tap("返回");
        await tap("统计");
        await page.evaluate(() => scrollTo(0, 0));
        await shot("stats");
        await tap("统计筛选");
        await tap("送女朋友");
        await tap("取消");
        assert.match(
          await page.locator(".insights .scopeLine").innerText(),
          /全部归属/,
        );
        await page.locator(".shareRow").first().tap();
        await page.locator(".shareRow[aria-pressed=true]").waitFor();
        await page
          .locator(".insights section")
          .first()
          .locator(".rankRow")
          .first()
          .tap();
        await tap("返回");
        await page.locator(".shareRow[aria-pressed=true]").tap();
        await tap("物品");
        await tap("记一物");
        await shot("add");
        const cover = await page.locator(".coverAction").evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll(".preview > *")].every((child) => {
            const b = child.getBoundingClientRect();
            return b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5;
          });
        });
        assert.ok(cover, [width, theme, scale, "cover"].join(" "));
        const paid = page.locator('input[name="paid"]');
        async function checkPaid(value, phase) {
          assert.equal(await paid.inputValue(), value);
          const [natural, available, left] = await paid.evaluate((el) => [
            el.scrollWidth,
            el.clientWidth,
            el.scrollLeft,
          ]);
          console.log(
            width,
            theme,
            scale,
            phase,
            value,
            natural,
            available,
            left,
          );
          assert.ok(
            natural <= available && left === 0,
            [width, theme, scale, phase, value].join(" "),
          );
        }
        for (const value of ["123456.78", "123456789.12"]) {
          await paid.fill(value);
          await checkPaid(value, "typing");
          await page.locator('input[name="name"]').focus();
          await checkPaid(value, "blur");
        }
        await tap("关闭");
        await page.locator(".editorHeader").waitFor({ state: "detached" });
        await tap("继续填写");
        await checkPaid("123456789.12", "draft");
        if (process.env.SCREENSHOTS && scale === 200) await shot("draft");
        await tap("放弃草稿");
        await tap("确认放弃");
        await page.locator(".editorHeader").waitFor({ state: "detached" });
        await tap("筛选与排序");
        await tap("送女朋友");
        if (theme === "dark") await page.keyboard.press("Escape");
        else await tap("取消");
        assert.equal(await card.count(), 6);
        await tap("筛选与排序");
        await tap("送女朋友");
        await tap("日均最低");
        await tap("一");
        await tap("应用");
        assert.equal(await card.count(), 1);
        const summary = page.locator(".summaryLine");
        await summary.locator("span").tap();
        assert.equal(await card.count(), 1);
        const text = await summary.locator("span").textContent();
        for (const part of ["送女朋友", "一", "日均最低"])
          assert.ok(text.includes(part));
        if (process.env.SCREENSHOTS && width === 320 && scale === 200)
          await shot("summary");
        await summary.getByRole("button", { name: "清除" }).tap();
        assert.equal(await card.count(), 6);
      }
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(40);
  await card.nth(39).waitFor();
  await page.evaluate(() => scrollTo(0, 1310));
  async function firstVisible() {
    await page.waitForTimeout(180);
    return card.evaluateAll((cards) => {
      const el = cards.find((el) => el.getBoundingClientRect().bottom > 0);
      return { id: el.dataset.itemId, top: el.getBoundingClientRect().top };
    });
  }
  const before = await firstVisible();
  for (const scale of [200, 100]) {
    await page.evaluate(
      (scale) => (document.documentElement.style.fontSize = scale + "%"),
      scale,
    );
    const after = await firstVisible();
    console.log("scroll anchor", scale, before, after);
    assert.equal(after.id, before.id);
    assert.ok(Math.abs(after.top - before.top) <= 1);
  }
  async function position(offset) {
    await card
      .nth(10)
      .evaluate(
        (el, offset) => scrollBy(0, el.getBoundingClientRect().top - offset),
        offset,
      );
    return firstVisible();
  }
  async function verifyAnchor(label, start, clamp = false) {
    const now = await firstVisible();
    console.log(label, start, now);
    assert.equal(now.id, start.id, label);
    assert.ok(
      clamp
        ? now.top > -162 && now.top < 0
        : Math.abs(now.top - start.top) <= 1,
      label,
    );
  }
  const zoom = (scale) =>
    page.evaluate(
      (scale) => (document.documentElement.style.fontSize = scale + "%"),
      scale,
    );
  await page.setViewportSize({ width: 320, height: 680 });
  await measure();
  const origin = await position(-65);
  await tap("统计");
  await zoom(200);
  await tap("物品");
  await verifyAnchor("hidden zoom", origin);
  await zoom(100);
  await measure();
  const deep = await position(-180);
  await zoom(200);
  await verifyAnchor("shorter", deep, true);
  await zoom(100);
  await verifyAnchor("taller", deep);
  await tap("统计");
  await zoom(200);
  await tap("物品");
  await verifyAnchor("hidden shorter", deep, true);
  await zoom(100);
  await verifyAnchor("hidden taller", deep);
  await page.setViewportSize({ width: 412, height: 915 });
  await page.evaluate(() => scrollTo(0, 0));
  await editPrice("123456.78");
  assert.equal((await measure()).cols, 2);
  const wideOrigin = await position(-65);
  await tap("统计");
  await page.setViewportSize({ width: 320, height: 680 });
  await tap("物品");
  assert.equal((await measure()).cols, 1);
  await verifyAnchor("hidden resize", wideOrigin);
} finally {
  await browser.close();
  await server.close();
}
