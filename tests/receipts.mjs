import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const dir = process.env.RECEIPT_VIDEO;
async function scenario(width, height, theme) {
  const record = dir && width === 390;
  const size = { width, height };
  const p = await browser.newPage({
    viewport: size,
    isMobile: true,
    hasTouch: true,
    reducedMotion: width === 412 ? "reduce" : "no-preference",
    recordVideo: record ? { dir, size } : undefined,
  });
  p.setDefaultTimeout(4500);
  const btn = (name) => p.getByRole("button", { name, exact: true }).last();
  const tap = (name) => btn(name).tap();
  const notice = p.locator(".islands:visible");
  const body = notice.locator(".grow").first();
  const cdp = await p.context().newCDPSession(p);
  async function swipe(dx) {
    const box = await body.boundingBox();
    const point = (i) => ({
      x: box.x + box.width / 2 + (dx * i) / 10,
      y: box.y + box.height / 2,
    });
    for (let i = 0; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: [point(i)],
      });
      await p.waitForTimeout(18);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await p.waitForTimeout(420);
  }
  async function layout() {
    await p.waitForTimeout(420);
    assert(
      await notice.evaluate((el) => {
        const dock = document.querySelector(".dock");
        return (
          el.getBoundingClientRect().bottom <
            dock.getBoundingClientRect().top &&
          [...dock.querySelectorAll("button")].every((b) => {
            const r = b.getBoundingClientRect();
            return b.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }) &&
          [el, ...el.querySelectorAll(".toast,.grow")].every(
            (n) => n.scrollWidth <= n.clientWidth + 1,
          )
        );
      }),
      theme + width,
    );
  }
  try {
    await p.goto(server.resolvedUrls.local[0]);
    await btn("记一物").waitFor();
    await p.evaluate(
      (t) => (document.documentElement.dataset.theme = t),
      theme,
    );
    for (const name of width === 390
      ? ["相机", "耳机", "键盘", "手表"]
      : ["相机"]) {
      await tap("记一物");
      await p.locator(".sheet input[name=name]").fill(name);
      await p.locator(".sheet input[name=paid]").fill("129");
      await tap("保存");
      await body.filter({ hasText: "已保存" }).waitFor();
    }
    await layout();
    await swipe(35);
    assert(
      await body.evaluate(
        (el) =>
          Math.abs(
            el.closest(".toast").getBoundingClientRect().left -
              el.closest(".islandSlot").getBoundingClientRect().left,
          ) < 1,
      ),
    );
    await swipe(-150);
    await notice.waitFor({ state: "hidden" });
    for (const name of width === 390
      ? ["手表", "键盘", "耳机", "相机"]
      : ["相机"]) {
      await p.locator(".card").filter({ hasText: name }).tap();
      await tap("更多");
      await tap("删除");
      await notice.waitFor();
    }
    await layout();
    if (width === 390) {
      await tap("展开通知");
      await layout();
      assert.equal(await notice.locator(".toast").count(), 3);
      await tap("下一组");
      assert.match(await body.innerText(), /相机/);
      await tap("下一组");
      await p.waitForTimeout(420);
      await notice
        .locator(".toast")
        .filter({ hasText: "键盘" })
        .getByText("撤销")
        .tap();
      await p.locator(".card").filter({ hasText: "键盘" }).waitFor();
      await tap("收起通知");
      await p.waitForTimeout(350);
    }
    if (width === 390) {
      const box = await body.boundingBox();
      const point = { x: box.x + 20, y: box.y + 20 };
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [point],
      });
      const seconds = notice.locator(".island > small").first();
      const frozen = await seconds.innerText();
      const held = await body.boundingBox();
      await p.waitForTimeout(1150);
      assert.equal(await seconds.innerText(), frozen);
      assert(Math.abs(held.y - box.y) < 1, "press must not relocate the stack");
      assert(Math.abs((await body.boundingBox()).y - box.y) < 1);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await swipe(150);
      await btn("撤销删除").waitFor();
    }
    await p.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await layout();
    if (dir) await p.screenshot({ path: dir + "/" + theme + width + ".png" });
    await tap(width === 390 ? "撤销删除" : "撤销");
    await p.locator(".card").first().waitFor();
    await p.waitForTimeout(500);
    await tap("账本");
    await tap("极速记一笔");
    await p.getByRole("dialog", { name: "极速记一笔" }).waitFor();
    await p.reload();
    await p
      .locator(".card")
      .filter({ hasText: width === 390 ? "手表" : "相机" })
      .waitFor();
    assert.equal(await p.locator(".card").count(), width === 390 ? 2 : 1);
    console.log(width, theme, "ok");
  } finally {
    await p.close();
    if (record) await p.video().saveAs(dir + "/" + theme + ".webm");
  }
}
try {
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [360, 780],
    [412, 915],
  ])
    for (const theme of ["dark", "light"]) await scenario(width, height, theme);
} finally {
  await browser.close();
  await server.close();
}
