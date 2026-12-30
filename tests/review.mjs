import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
export async function review(browser, url) {
  for (const theme of ["dark", "light"])
    await detailTransition(browser, url, theme);
  await detailTransition(browser, url);
}
async function detailTransition(browser, url, theme) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(4000);
  const find = (s) => page.locator(s),
    button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(url);
  await reveal(page);
  await button("新增记录").waitFor();
  await page.evaluate(async (large) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("items", "readwrite");
    for (let n = 0; n < 12; n++)
      tx.objectStore("items").add({
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
        id: String(n).padStart(2, "0"),
        name: large ? "合成手机 vivo X200 防摔软壳 透明磨砂版" : "样品" + n,
        categoryId: n === 11 ? "home" : "digital",
        purchasePrice: n === 1 ? 1299900 : n === 11 ? 6800 : 10000,
        purchaseDate: new Date().toLocaleDateString("sv-SE"),
        channel: "京东",
        status: "active",
        itemKind: "durable",
        isReceivedGift: false,
        ownerId: "self",
        tags: [],
        createdAt: 1,
        updatedAt: 1,
      });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, !!theme);
  await page.reload();
  await reveal(page);
  const right = find(".card").nth(1);
  await right.waitFor();
  if (theme === "light") {
    await button("设置").tap();
    await button("浅色").tap();
    await button("物品").tap();
  }
  if (theme)
    await page.addStyleTag({ content: "html{font-size:200% !important}" });
  await page.waitForTimeout(350);
  const trace = async () =>
    page.evaluate(() => {
      window.framesLog = [];
      const start = performance.now();
      function frame() {
        const el = document.querySelector(".detail");
        if (el) {
          const rect = (s) => el.querySelector(s).getBoundingClientRect();
          const a = el.getBoundingClientRect(),
            b = rect(".cover"),
            t = rect("h1"),
            m = rect(".stack");
          window.framesLog.push(
            [
              performance.now() - start,
              a.x,
              a.width,
              b.x,
              b.width,
              t.bottom - m.top,
              100 *
                Number(getComputedStyle(el.querySelector(".stack")).opacity),
            ].map(Math.round),
          );
        }
        if (performance.now() - start < 480) requestAnimationFrame(frame);
      }
      frame();
    });
  const result = async () => {
    await page.waitForTimeout(510);
    return page.evaluate(() => window.framesLog);
  };
  await trace();
  if (theme) await right.locator(".title").tap();
  else await right.click();
  const enter = await result();
  if (theme) {
    const visible = enter.filter((frame) => frame[6] >= 10);
    assert.ok(
      visible.length > 2 && visible.every((frame) => frame[5] <= 1),
      theme + " large title overlaps metadata",
    );
    await page.close();
    return;
  }
  await trace();
  await button("返回").click();
  const exit = await result();
  function contained(frames) {
    assert.ok(frames.length > 2);
    for (const [, x, w, left, width] of frames) {
      assert.ok(
        left >= x - 2 && left + width <= x + w + 2,
        JSON.stringify({ x, w, left, width }),
      );
      if (w <= 200) assert.ok(x >= 165, "right card jumped left");
    }
  }
  contained(enter);
  contained(exit);
  assert.ok(
    enter.every(([, , , , , overlap, opacity]) => opacity < 10 || overlap <= 1),
    "title overlaps metadata",
  );
  await right.click();
  await page.waitForTimeout(520);
  const session = await page.context().newCDPSession(page);
  const touch = (type, y) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: y ? [{ x: 170, y }] : [],
    });
  await touch("touchStart", 125);
  for (let y = 145; y <= 285; y += 20) await touch("touchMove", y);
  await trace();
  await touch("touchEnd");
  contained(await result());
  await button("返回").waitFor({ state: "hidden" });
  await session.detach();
  await button("筛选与排序").click();
  await find(".strip button").filter({ hasText: "数码" }).click();
  await button("应用").click();
  await page.waitForTimeout(500);
  await page.evaluate(() => scrollTo(0, 900));
  await page.waitForTimeout(180);
  await page.evaluate(() => scrollTo(0, 0));
  await page.evaluate(async () => {
    for (let i = 0; i < 12; i++) {
      await new Promise(requestAnimationFrame);
      if (document.querySelector(".overview .past,main header .past"))
        throw Error("stale digits on re-entry");
    }
  });
  assert.equal(
    await find(".overview small .sr-only").first().textContent(),
    "¥13,999.00",
  );
  for (const i of [0, 1]) {
    await find(".card")
      .filter({ hasText: new RegExp("^样品" + i + "现价|^样品" + i + "陪伴") })
      .click();
    await button("更多").click();
    await button("删除").click();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".card").length === n,
      10 - i,
    );
  }
  for (const i of [0, 1]) {
    await button("撤销").click();
    await page.waitForFunction(
      (i) => document.activeElement?.dataset.itemId === "0" + i,
      i,
    );
  }
  await right.click();
  await button("更多").click();
  await button("删除").click();
  await button("筛选与排序").click();
  await find(".strip button").filter({ hasText: "家居" }).click();
  await button("应用").click();
  await button("撤销").click();
  await page.waitForFunction(
    () => document.activeElement === document.querySelector("main h1"),
  );
  await page.reload();
  await reveal(page);
  await right.waitFor();
  await page.addStyleTag({ content: "html{font-size:200%}" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 480 });
    await button("新增记录").click();
    await button("记好物").click();
    await button("导入链接或图片").click();
    await button("粘贴商品链接").click();
    const label = find(".layer:not([inert]) .pasteLabel");
    await label.waitFor();
    assert.equal(await label.innerText(), "粘贴链接或分享口令自动识别");
    assert.ok(
      await label.evaluate(
        (el) =>
          el.scrollHeight <= el.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1,
      ),
    );
    if (process.env.SCREENSHOTS) {
      await page.waitForTimeout(350);
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-prompt.png",
      });
    }
    await button("完成").click();
    await button("关闭").click();
    if (width === 390) await right.click();
    const money = find(
      width === 390 ? ".detail .display .money" : ".overview > .money",
    ).first();
    await money.waitFor();
    await page.waitForTimeout(520);
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-amount.png",
      });
    assert.ok(
      await money.evaluate((el) => {
        const last = el.querySelector(".wheelGroup:last-child");
        return (
          last?.textContent.endsWith(".00") &&
          last.getClientRects().length === 1 &&
          document.documentElement.scrollWidth <= innerWidth
        );
      }),
    );
    if (width === 390) await button("返回").click();
  }
  console.log(
    "right card, pull-back, scroll re-entry, queued undo and large text passed",
  );
  await page.close();
}

export async function sources(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(4000);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const field = (name) =>
    page.locator('.layer:not([inert]) [name="' + name + '"]');
  const first = "https://item.jd.com/first",
    second = "https://item.jd.com/second";
  let blocked = false;
  await page.route(second, (r) =>
    blocked
      ? r.fulfill({ status: 403 })
      : r.fulfill({
          contentType: "text/html",
          body: '<script type="application/ld+json">{"@type":"Product","name":"乙商品","offers":{"priceCurrency":"CNY","price":765}}</script>',
        }),
  );
  await page.goto(url);
  await reveal(page);
  const identify = async () => {
    if (
      !(await page.locator(".layer:not([inert]) .paste textarea").isVisible())
    ) {
      await click("导入链接或图片");
      await click("粘贴商品链接");
    }
    await page.locator(".layer:not([inert]) .paste textarea").fill(second);
    await click("完成");
    await page.getByText(/已读取公开信息/).waitFor();
  };
  await click("新增记录");
  await click("记好物");
  await field("name").fill("甲商品");
  await field("paid").fill("14");
  await page.locator(".extra summary").click();
  await field("url").fill(first);
  await click("保存");
  await page.locator(".card").click();
  await click("编辑");
  await identify();
  assert.equal(await field("current").inputValue(), "");
  await click("保存");
  await page.locator(".sheet").waitFor({ state: "detached" });
  await page.reload();
  await reveal(page);
  await page.locator(".card").click();
  await click("编辑");
  assert.equal(await field("url").inputValue(), first);
  assert.equal(await field("current").inputValue(), "");
  await identify();
  await click(/采用新链接/);
  assert.equal(await field("current").inputValue(), "765.00");
  assert.equal(await field("url").inputValue(), second);
  await click("放弃草稿");
  await click("确认放弃");
  await click("返回");
  await click("新增记录");
  await click("记好物");
  await identify();
  await field("paid").fill("25");
  blocked = true;
  await click("重试");
  await page.getByText(/平台需要登录或验证/).waitFor();
  assert.equal(await field("name").inputValue(), "乙商品");
  assert.equal(await field("current").inputValue(), "765.00");
  await click("保存");
  await page.locator(".card").nth(1).waitFor();
  await page.reload();
  await reveal(page);
  await page.getByText("乙商品", { exact: true }).click();
  await page
    .getByText("¥765.00", { exact: true })
    .first()
    .waitFor({ state: "attached" });
  await page.close();
  console.log(
    "source mismatch, adoption, same-source 403 and persistence passed",
  );
}

// Exercise the real entry flow and read back the stored source tuple after every reload.
export async function sourceEdits(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const field = (name) =>
    page.locator('.layer:not([inert]) [name="' + name + '"]');
  const share = page.locator(".layer:not([inert]) .paste textarea");
  const source = "https://item.jd.com/second",
    image = "https://item.jd.com/new.svg";
  let blocked = false;
  await page.route("https://item.jd.com/**", (route) => {
    if (route.request().url().endsWith(".svg"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30"/></svg>',
      });
    return route.fulfill(
      blocked
        ? { status: 403 }
        : {
            contentType: "text/html",
            body:
              '<script type="application/ld+json">' +
              JSON.stringify({
                "@type": "Product",
                image,
                offers: { priceCurrency: "CNY", price: 765 },
              }) +
              "</script>",
          },
    );
  });
  await page.goto(url);
  await reveal(page);
  await click("新增记录");
  await click("记好物");
  await field("name").fill("台灯");
  await field("paid").fill("25");
  await page.locator(".extra summary").click();
  await field("current").fill("19");
  async function saveAndRead() {
    await click("保存");
    await page.locator(".sheet").waitFor({ state: "detached" });
    await page.reload();
    await reveal(page);
    await page.locator(".card").click();
    await click("编辑");
    return page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("WorthIt");
        request.onsuccess = () => resolve(request.result);
      });
      const row = await new Promise((resolve) => {
        const request = db.transaction("items").objectStore("items").getAll();
        request.onsuccess = () => resolve(request.result[0]);
      });
      db.close();
      return [
        row.sourceUrl,
        row.currentPrice,
        row.currentPriceUpdatedAt,
        row.imageDataUrl,
        row.purchasePrice,
      ];
    });
  }
  const original = await saveAndRead();
  assert.equal(original[1], 1900);
  assert.ok(original[2] > 0);
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill("【淘宝】台灯 ¥25");
  await click("完成");
  await page.getByText(/未找到可打开的链接/).waitFor();
  assert.deepEqual(await saveAndRead(), original);
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.pressSequentially(source);
  await click("完成");
  await page.getByText(/已读取公开信息/).waitFor();
  assert.deepEqual(await saveAndRead(), original);
  await field("url").fill("h");
  await field("url").fill("");
  assert.deepEqual(await saveAndRead(), original);
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill(source);
  await click("完成");
  await page.getByText(/已读取公开信息/).waitFor();
  await click(/采用新链接/);
  const accepted = await saveAndRead();
  assert.ok(accepted[2] > original[2]);
  assert.deepEqual(accepted, [source, 76500, accepted[2], image, 2500]);
  await field("url").fill("");
  await field("url").fill(source);
  assert.deepEqual(await saveAndRead(), accepted);
  await field("current").fill("");
  await click("封面操作");
  await click("移除封面");
  await saveAndRead();
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill(source);
  await click("完成");
  await page.getByText(/已读取公开信息/).waitFor();
  assert.equal(await field("current").inputValue(), "765.00");
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill("");
  await click("完成");
  blocked = true;
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill(source);
  await click("完成");
  await page.getByText(/平台需要登录或验证/).waitFor();
  const filled = await saveAndRead();
  assert.ok(filled[2] > accepted[2]);
  assert.deepEqual(filled, [source, 76500, filled[2], image, 2500]);
  {
    await click("导入链接或图片");
    await click("粘贴商品链接");
  }
  await share.fill("https://item.jd.com/blocked-change");
  await click("完成");
  await page
    .getByText(/新链接未读取到价格和图片，采用后会移除旧来源/)
    .waitFor();
  assert.equal(await field("current").inputValue(), "765.00");
  await field("url").fill("");
  assert.deepEqual(await saveAndRead(), [
    undefined,
    undefined,
    undefined,
    undefined,
    2500,
  ]);
  await page.close();
  console.log(
    "unlinked edits, adoption, URL reversal, retry after clear, removal persisted",
  );
}
