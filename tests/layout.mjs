import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { mkdir } from "node:fs/promises";

export async function layout(browser, url, width, height) {
  const video = process.env.LAYOUT_VIDEO;
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: width < 1000,
    hasTouch: true,
    locale: "zh-CN",
    reducedMotion: width === 412 ? "reduce" : "no-preference",
    recordVideo: video ? { dir: video } : undefined,
  });
  const errors = [];
  const check = (ok, name) => {
    if (!ok) errors.push(name);
  };
  const find = (s) => page.locator(s),
    button = (name) => page.getByRole("button", { name, exact: true }).last();
  const tap = (name) => button(name).tap();
  const hit = (loc) =>
    loc.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(x + width / 2, y + height / 2),
      );
    });
  const settle = () => page.waitForTimeout(480);
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await mkdir(process.env.SCREENSHOTS, { recursive: true });
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
      });
    }
  };
  page.setDefaultTimeout(5000);
  if (video) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: 200000,
      uploadThroughput: 90000,
    });
  }
  await page.route("https://item.jd.com/**", (route) =>
    route.fulfill({ status: 403 }),
  );
  await page.goto(url, { timeout: 30000 });
  await reveal(page);
  await button("新增记录").waitFor();
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction("items", "readwrite");
    for (let i = 0; i < 5; i++)
      tx.objectStore("items").add({
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
        id: String(i),
        name: ["耳机", "台灯", "背包", "手表", "相机"][i],
        categoryId: i ? "home" : "digital",
        purchasePrice: 32000 - i * 1000,
        purchaseDate: new Date().toLocaleDateString("sv-SE"),
        channel: "官网",
        status: "active",
        itemKind: "durable",
        isReceivedGift: false,
        ownerId: "self",
        tags: [],
        sourceUrl: "https://item.jd.com/old",
        createdAt: 1,
        updatedAt: 1,
      });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload({ timeout: 30000 });
  await reveal(page);
  await tap("统计");
  await tap("统计筛选");
  await tap("全部含已出退役");
  await tap("应用");
  const rows = find(".insights section:last-child .rankRow");
  await rows.last().waitFor();
  await settle();
  for (const row of [rows.first(), rows.last()]) {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await row.scrollIntoViewIfNeeded();
    await settle();
    const initial = await row.evaluate((el) => {
      window.samples = [];
      function sample() {
        window.samples.push([innerWidth, scrollY]);
        window.frame = requestAnimationFrame(sample);
      }
      sample();
      return [innerWidth, scrollY, el.getBoundingClientRect().top];
    });
    await row.tap();
    await settle();
    await tap("返回");
    await settle();
    const final = await row.evaluate((el) => {
      cancelAnimationFrame(window.frame);
      return [
        Math.max(...samples.map((a) => a[0])),
        scrollY,
        el.getBoundingClientRect().top,
        document.activeElement === el,
        Math.min(...samples.map((a) => a[1])),
      ];
    });
    console.log(width, "rank", initial, final);
    check(
      final[0] === initial[0] &&
        Math.abs(final[1] - initial[1]) < 2 &&
        Math.abs(final[2] - initial[2]) < 2 &&
        final[3] &&
        Math.abs(final[4] - initial[1]) < 2,
      "rank viewport or focus",
    );
  }
  await tap("物品");
  await find(".card").filter({ hasText: "耳机" }).tap();
  await settle();
  for (const scale of [100, 200]) {
    await page.evaluate(
      (n) => (document.documentElement.style.fontSize = n + "%"),
      scale,
    );
    await tap("已出闲置");
    await find(".settlement input[name=refund]").fill("120");
    await settle();
    check(await hit(button("确认已出")), "initial confirm " + scale);
    check(
      await find(".settlement").evaluate((el) => {
        const buttons = el.lastElementChild.getBoundingClientRect();
        return Array.from(el.querySelectorAll("input,.money,p")).every(
          (node) => {
            const box = node.getBoundingClientRect();
            return (
              box.top >= buttons.bottom ||
              box.bottom <= buttons.top ||
              node.closest(".settlementFields")?.getBoundingClientRect()
                .bottom <= buttons.top
            );
          },
        );
      }),
      "settlement overlap " + scale,
    );
    const date = find(".settlement input[name=end]");
    await date.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("date-" + scale);
    check(await hit(date), "date " + scale);
    const comparison = find(".settlement .money").nth(2);
    await comparison.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("comparison-" + scale);
    check(await hit(comparison), "new net " + scale);
    check(await hit(button("确认已出")), "confirm " + scale);
    await tap("取消");
  }
  await tap("编辑");
  await tap("导入链接或图片");
  await tap("粘贴商品链接");
  const paste = find(".sheet .paste textarea");
  await paste.fill("https://item.jd.com/blocked");
  await tap("完成");
  const warning = page.getByText(/新链接未读取到价格和图片/);
  await warning.waitFor();
  await warning.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle();
  await shot("blocked-200");
  check(await hit(button("放弃草稿")), "discard");
  if (await hit(button("关闭"))) {
    await tap("关闭");
    await settle();
    await tap("继续填写");
    await settle();
    await tap("导入链接或图片");
    await tap("粘贴商品链接");
    check(
      (await paste.inputValue()) === "https://item.jd.com/blocked",
      "draft",
    );
    await tap("完成");
    await tap("关闭");
  } else {
    errors.push("close");
    await page.keyboard.press("Escape");
  }
  await settle();
  await tap("返回");
  await settle();
  await tap("设置");
  await tap("本地备份");
  await find(".preferences input[type=file]").setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  await page.getByText(/无法恢复/).waitFor();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(3100);
  await shot("invalid-200");
  await button("导入恢复").evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  check(await hit(button("导入恢复")), "retry");
  await tap("返回设置");
  await tap("关于、隐私与更新");
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await settle();
  check(
    await find(".preferences section:last-child small").evaluate((el) => {
      const r = el.getBoundingClientRect(),
        feedback = document.querySelector(".feedback")?.getBoundingClientRect();
      return (
        r.bottom <=
          document.querySelector(".nav").getBoundingClientRect().top &&
        (!feedback || feedback.bottom <= r.top || feedback.top >= r.bottom)
      );
    }),
    "privacy text",
  );
  await page.close();
  console.log(width, "layout", errors);
  assert.deepEqual(errors, []);
}
if (import.meta.main) {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  const browser = await chromium.launch();
  try {
    const results = await Promise.allSettled(
      [
        [390, 844],
        [320, 480],
        [1440, 900],
      ].map(([w, h]) => layout(browser, server.resolvedUrls.local[0], w, h)),
    );
    for (const r of results)
      if (r.status === "rejected") {
        console.error(r.reason);
        process.exitCode = 1;
      }
  } finally {
    await browser.close();
    await server.close();
  }
}
