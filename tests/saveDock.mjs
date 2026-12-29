import assert from "node:assert/strict";
import { reveal } from "./reveal.mjs";

export async function saveDock(browser, url, target, times, reducedMotion) {
  const page = await browser.newPage({
    viewport:
      target === "设置"
        ? { width: 390, height: 844 }
        : { width: 412, height: 892 },
    isMobile: true,
    hasTouch: true,
    reducedMotion,
  });
  page.setDefaultTimeout(4500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tap = (name) => button(name).tap();
  const menu = page.getByRole("dialog", { name: "新增记录" });
  const settings = target === "设置";
  const result = settings ? page.locator(".preferences") : menu;
  async function save(name, paid) {
    await tap("记好物");
    await page.locator(".sheet input[name=name]").fill(name);
    await page.locator(".sheet input[name=paid]").fill(paid);
    await tap("保存");
    await page
      .locator(".islands:visible .grow")
      .filter({ hasText: "已保存" })
      .first()
      .waitFor();
  }
  try {
    await page.goto(url);
    await reveal(page);
    await tap("新增记录");
    await page.evaluate(() => {
      window.hits = [];
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (window.receiptTime)
            window.hits.push([
              Math.round(performance.now() - window.receiptTime),
              event.target.closest("button")?.getAttribute("aria-label") ||
                event.target.closest("button")?.innerText ||
                event.target.className,
            ]);
        },
        true,
      );
      const observer = new MutationObserver(() => {
        if (
          document
            .querySelector(".islands .grow")
            ?.textContent.includes("已保存")
        ) {
          window.receiptTime = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await save("合成手表", "129");
    const dock = settings
      ? page.locator(".dock button").filter({ hasText: "设置" })
      : page.locator(".dock .add");
    const box = await dock.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Absolute offsets from the receipt. Locator.tap would wait out the bug.
    const elapsed = () =>
      page.evaluate(() => performance.now() - window.receiptTime);
    for (const t of times) {
      await page.waitForTimeout(Math.max(0, t - (await elapsed())));
      await page.touchscreen.tap(x, y);
    }
    console.log(target, reducedMotion, await page.evaluate(() => window.hits));
    assert.equal(await result.count(), 1);
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/" +
          target +
          times.join("-") +
          reducedMotion +
          ".png",
      });
    if (!settings && times.length > 1) {
      await tap("取消");
      await menu.waitFor({ state: "detached" });
      await page.touchscreen.tap(x, y);
      await menu.waitFor();
      await save("合成耳机", "58");
      await page.locator(".card").nth(1).waitFor();
    }
    await page.reload();
    await reveal(page);
    const cards = page.locator(".card");
    await cards.first().waitFor();
    assert.equal(await cards.count(), !settings && times.length > 1 ? 2 : 1);
    assert.equal(await cards.filter({ hasText: "合成手表" }).count(), 1);
    if (!settings && times.length > 1) {
      assert.equal(await cards.filter({ hasText: "合成耳机" }).count(), 1);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      await page.locator(".quick").waitFor();
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      assert.equal(await menu.count(), 0);
      assert.equal(await page.locator(".quick").count(), 1);
    }
  } finally {
    await page.close();
  }
}
