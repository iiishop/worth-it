import { preferences } from "./preferences.mjs";
import { reveal, pickAcrossBackground } from "./reveal.mjs";
import { priceWindows } from "./priceWindows.mjs";
import { layout } from "./layout.mjs";
import { recovery } from "./recovery.mjs";
import { insights } from "./insights.mjs";
import { review, sources, sourceEdits } from "./review.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { mkdir } from "node:fs/promises";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const evidence = process.env.SCREENSHOTS;
if (evidence) await mkdir(evidence, { recursive: true });
async function scenario(width, height, quiet) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: "zh-CN",
    isMobile: true,
    hasTouch: true,
    reducedMotion: quiet ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const find = (selector) => page.locator(selector);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const click = (name) => button(name).click();
  const input = (name) => find('.layer:not([inert]) [name="' + name + '"]');
  async function capture(name) {
    await page.waitForTimeout(350);
    const overflow = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(".sheet,.detail,.body"),
      ]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.className),
    );
    assert.deepEqual(overflow, [], name);
    if (evidence)
      await page.screenshot({
        path: evidence + "/" + width + "-" + name + ".png",
      });
  }
  const share = find(".layer:not([inert]) .paste textarea");
  const paste = async (text) => {
    if (!(await share.isVisible())) {
      await click("导入链接或图片");
      await click("粘贴商品链接");
    }
    return share.evaluate((el, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        }),
      );
    }, text);
  };
  const card = find(".card").filter({ hasText: "耳机" });
  let price = 279;
  await page.route("https://item.jd.com/**", (route) => {
    if (route.request().url().endsWith("/slow"))
      return new Promise((resolve) => setTimeout(resolve, 700))
        .then(() => route.fulfill({ body: "<title>旧商品</title>" }))
        .catch(() => {});
    if (route.request().url().endsWith("/blocked"))
      return route.fulfill({ status: 403, body: "登录后查看" });
    if (route.request().url().endsWith(".svg"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e4e2d9"/><path d="M45 128V94a55 55 0 0 1 110 0v34" stroke="#3a4240" stroke-width="14" fill="none"/><rect x="28" y="94" width="44" height="69" rx="17" fill="#222826"/><rect x="128" y="94" width="44" height="69" rx="17" fill="#222826"/></svg>',
      });
    return route.fulfill({
      contentType: "text/html",
      body:
        '<script type="application/ld+json">' +
        JSON.stringify({
          "@type": "Product",
          name: "降噪耳机",
          image: "/sample.svg",
          offers: { priceCurrency: "CNY", price },
        }) +
        "</script>",
    });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  await click("新增记录");
  await click("记好物");
  if (width === 390) {
    await paste("旧 https://item.jd.com/slow");
    await click("关闭");
    await click("继续填写");
    await click("记好物 继续填写");
    assert.equal(
      await find(".layer:not([inert])").getByText("正在读取公开信息").count(),
      0,
    );
    await paste("旧 https://item.jd.com/slow");
  }
  await paste("【京东】耳机 ¥299 https://item.jd.com/sample");
  await page.waitForFunction(
    () => document.querySelector(".preview img")?.naturalWidth,
  );
  assert.equal(await input("paid").inputValue(), "");
  assert.equal(await input("current").inputValue(), "279.00");
  await capture("parsed");
  await input("paid").fill("320");
  await page.getByRole("button", { name: /^分类 / }).click();
  await click("数码");
  await click("关闭");
  await click("继续填写");
  await click("记好物 继续填写");
  assert.equal(await input("paid").inputValue(), "320");
  await button("保存").evaluate((b) => {
    b.click();
    b.click();
  });
  await card.waitFor();
  assert.equal(await find(".card").count(), 1);
  await click("新增记录");
  await click("记好物");
  await paste("【京东】台灯 ¥68 https://item.jd.com/blocked");
  await page.getByText(/平台需要登录或验证/).waitFor();
  await capture("blocked");
  const file = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1800;
    canvas.height = 1600;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#efe3cc";
    ctx.fillRect(0, 0, 1800, 1600);
    ctx.fillStyle = "#876340";
    ctx.fillRect(850, 640, 100, 640);
    ctx.fillRect(560, 1250, 680, 75);
    ctx.fillStyle = "#c47541";
    ctx.beginPath();
    ctx.moveTo(680, 280);
    ctx.lineTo(1120, 280);
    ctx.lineTo(1380, 830);
    ctx.lineTo(420, 830);
    ctx.fill();
    return canvas.toDataURL().split(",")[1];
  });
  await pickAcrossBackground(
    page,
    find(".layer:not([inert]) input[type=file]"),
    {
      name: "sample.png",
      mimeType: "image/png",
      buffer: Buffer.from(file, "base64"),
    },
  );
  await page.waitForFunction(
    () =>
      document.querySelector(".layer:not([inert]) .preview img")
        ?.naturalWidth === 1440,
  );
  await click("填入购入价");
  await page.getByRole("button", { name: /^分类 / }).click();
  await click("家居");
  await click("保存");
  await find(".card").nth(1).waitFor();
  await page.reload();
  await reveal(page);
  await card.waitFor();
  await capture("grid");
  assert.equal(
    await find(".card")
      .filter({ hasText: "台灯" })
      .locator("img")
      .evaluate((img) => img.naturalWidth),
    1440,
  );
  await button("筛选与排序").click();
  await find(".strip button").filter({ hasText: "数码" }).click();
  await button("应用").click();
  assert.equal(await find(".card").count(), 1);
  assert.deepEqual(await find(".overview .sr-only").allTextContents(), [
    "¥320.00",
    "¥388.00",
    "¥388.00",
  ]);
  await card.click();
  await capture("detail");
  const chart = find(".priceTrend");
  await chart
    .locator("output")
    .filter({ hasText: "自动抓取 · ¥279.00" })
    .waitFor();
  assert.equal(await chart.locator(".trendDraw").count(), quiet ? 0 : 1);
  const plot = chart.locator(".trendPlot");
  await plot.tap({ position: { x: 4, y: 50 } });
  assert.match(await chart.locator("output").innerText(), /与购入价持平/);
  await chart.getByRole("slider").press("End");
  assert.match(await chart.locator("output").innerText(), /比购入低 ¥41.00/);
  assert.match(await find(".milestone").innerText(), /今日卖出/);
  await click("编辑");
  await input("name").fill("旅行耳机");
  await click("保存");
  await page.getByRole("heading", { name: "旅行耳机" }).waitFor();
  price = 198;
  const rates = () =>
    find(".dailyPair .sr-only,.estimate .sr-only").allTextContents();
  assert.deepEqual(await rates(), ["¥320.00", "¥41.00"]);
  await click("刷新现价");
  await button("采用现价").waitFor();
  assert.deepEqual(await rates(), ["¥320.00", "¥122.00"]);
  assert.deepEqual(await find(".pricePreview .sr-only").allTextContents(), [
    "¥279.00",
    "¥198.00",
    "−¥81.00",
    "−¥122.00",
  ]);
  await capture("candidate");
  await click("取消");
  assert.deepEqual(await rates(), ["¥320.00", "¥41.00"]);
  assert.equal(await find(".valuePanel dd .sr-only").textContent(), "¥279.00");
  await click("刷新现价");
  await click("采用现价");
  await page.getByText("现价已更新").waitFor();
  assert.ok((await find("dd .sr-only").allTextContents()).includes("¥198.00"));
  assert.deepEqual(await rates(), ["¥320.00", "¥122.00"]);
  if (width === 390 || quiet) {
    await find(".detail").evaluate((el) => (el.scrollTop = 0));
    const session = await page.context().newCDPSession(page);
    const touch = (type, y) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y ? [{ x: 165, y }] : [],
      });
    for (const length of [2, 16]) {
      await touch("touchStart", 130);
      for (let i = 1; i <= length; i++) await touch("touchMove", 130 + i * 10);
      if (quiet) assert.equal((await find(".detail").boundingBox()).y, 0);
      await touch("touchEnd");
      if (length === 2)
        await page.waitForFunction(
          () =>
            Math.abs(
              document.querySelector(".detail")?.getBoundingClientRect().y,
            ) < 0.25,
        );
    }
    await page.waitForFunction(() => document.activeElement?.matches(".card"));
    await session.detach();
  } else await click("返回");
  await card.click();
  await click("已出闲置");
  await input("refund").fill("120");
  await find(".settlement").scrollIntoViewIfNeeded();
  await capture("sold");
  // A pull-back interrupted by reopening the same item must release its offset.
  if (width === 390)
    assert.ok(Math.abs((await find(".detail").boundingBox()).y) < 0.25);
  await click("确认已出");
  await button("恢复服役中").waitFor();
  assert.equal(await find(".display .sr-only").textContent(), "¥200.00");
  assert.match(await find(".milestone").innerText(), /回血 ¥120.00/);
  await click("更多");
  await click("删除");
  await click("撤销");
  await card.waitFor();
  await page.reload();
  await reveal(page);
  await page.waitForFunction(
    () => document.querySelector(".card img")?.naturalWidth,
  );
  assert.equal(await find(".card").count(), 2);
  assert.equal(await card.locator(".cardMetric").textContent(), "¥200.00/天");
  if (width === 390) {
    await find(".card").filter({ hasText: "台灯" }).click();
    await page.getByText(/暂时取不到现价/).waitFor();
    assert.equal(
      await page.getByText("去原 App 查看").getAttribute("href"),
      "https://item.jd.com/blocked",
    );
    await click("已退役");
    await click("确认退役");
    await button("恢复服役中").waitFor();
    await click("更多");
    await click("删除");
    await click("撤销");
    await find(".card").nth(1).waitFor();
    await page.reload();
    await reveal(page);
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".card img")].some(
        (i) => i.naturalWidth === 1440 && i.src.startsWith("data:image/jpeg"),
      ),
    );
    await page.addStyleTag({ content: "html{font-size:200%}" });
    await capture("large");
    assert.equal(
      await find(".gridlist").evaluate(
        (e) => getComputedStyle(e).gridTemplateColumns.split(" ").length,
      ),
      1,
    );
  }
  assert.deepEqual(errors, []);
  console.log(width, height, quiet ? "reduced" : "motion", "passed");
  await page.close();
}
try {
  await priceWindows(browser, server.resolvedUrls.local[0]);
  await preferences(browser, server.resolvedUrls.local[0]);
  await recovery(browser, server.resolvedUrls.local[0]);
  await sourceEdits(browser, server.resolvedUrls.local[0]);
  await sources(browser, server.resolvedUrls.local[0]);
  await review(browser, server.resolvedUrls.local[0]);
  for (const [w, h] of [
    [360, 780],
    [390, 844],
    [412, 915],
    [320, 480],
  ]) {
    await scenario(w, h, w === 412);
    await layout(browser, server.resolvedUrls.local[0], w, h);
    await insights(browser, server.resolvedUrls.local[0], w, h);
  }
} finally {
  await browser.close();
  await server.close();
}
