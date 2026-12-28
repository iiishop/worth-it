import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const dir = process.env.RECEIPT_VIDEO;
async function scenario(width, height, theme) {
  const record = dir && width === 390;
  const four = width === 390 || width === 412;
  const single =
    width === 320
      ? "无线降噪蓝牙耳机旗舰版深空灰含充电盒及替换耳塞两套官方标配第二代支持多设备切换及无线充电升级版带保护套"
      : "相机";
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
  async function scrollUp(r) {
    for (let i = 0; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height - 5 - i * 16 }],
      });
      await p.waitForTimeout(25);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await p.waitForTimeout(460);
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
    await reveal(p);
    await btn("新增记录").waitFor();
    await p.evaluate(
      (t) => (document.documentElement.dataset.theme = t),
      theme,
    );
    for (const name of four ? ["相机", "耳机", "键盘", "手表"] : [single]) {
      await tap("新增记录");
      await tap("记好物");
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
    for (const name of four ? ["手表", "键盘", "耳机", "相机"] : [single]) {
      await p.locator(".card").filter({ hasText: name }).tap();
      await tap("更多");
      await tap("删除");
      await notice.waitFor();
    }
    await layout();
    if (four) {
      if (width === 412)
        await p.evaluate(
          () => (document.documentElement.style.fontSize = "200%"),
        );
      const hitTargets = async () => {
        const targets = await p
          .locator(".textAxis:visible button, .dock button, .quickLink:visible")
          .evaluateAll((nodes) =>
            nodes.flatMap((b) => {
              const r = b.getBoundingClientRect(),
                y = r.top + r.height / 2;
              if (y <= 0 || y >= innerHeight) return [];
              const hit = document.elementFromPoint(r.left + r.width / 2, y);
              return hit?.closest(".islands") ? [b.innerText] : [];
            }),
          );
        assert.deepEqual(targets, []);
      };
      if (width === 390) {
        for (const action of ["展开通知", "收起通知", "展开通知"]) {
          await p.evaluate(() => {
            window.points = [];
            function frame() {
              const card = document.querySelector(".islandSlot");
              window.points.push(card.getBoundingClientRect().top);
              window.loop = requestAnimationFrame(frame);
            }
            frame();
          });
          await tap(action);
          await p.waitForTimeout(460);
          const ys = await p.evaluate(() => {
            cancelAnimationFrame(window.loop);
            return window.points;
          });
          const travel = Math.abs(ys.at(-1) - ys[0]);
          const step = Math.max(
            ...ys.slice(1).map((v, i) => Math.abs(v - ys[i])),
          );
          console.log(action, Math.round(travel), Math.round(step));
          assert(travel > 0 && step < travel / 2, "continuous stack travel");
        }
      } else await tap("展开通知");
      await layout();
      await hitTargets();
      assert.equal(await notice.locator(".toast").count(), 3);
      const toolY = async () => (await btn("下一组").boundingBox()).y;
      const anchor = await toolY();
      await tap("下一组");
      assert.match(await body.innerText(), /相机/);
      assert(Math.abs((await toolY()) - anchor) < 1);
      await tap("下一组");
      await p.waitForTimeout(420);
      assert(Math.abs((await toolY()) - anchor) < 1);
      const undoNamed = (name) =>
        notice.getByRole("button", { name: "撤销 · " + name, exact: true });
      await undoNamed("键盘").tap();
      await p.locator(".card").filter({ hasText: "键盘" }).waitFor();
      await layout();
      await hitTargets();
      if (width === 412) {
        for (const name of ["手表", "耳机"]) {
          await notice
            .locator(".toast")
            .filter({ hasText: name })
            .getByRole("button", { name: "收起提示" })
            .tap();
          await p.waitForTimeout(280);
        }
        await tap("收起通知");
        await tap("展开通知");
        await layout();
        await hitTargets();
        for (const name of ["手表", "耳机"]) {
          assert.match(
            await undoNamed(name).locator("..").innerText(),
            new RegExp(name),
          );
        }
        if (dir)
          await p.screenshot({ path: dir + "/" + theme + "-expanded.png" });
        await scrollUp(await body.boundingBox());
        const list = notice.locator(".islandList");
        assert(
          await list.evaluate(
            (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
          ),
          "touch scrolling reaches the last action",
        );
        assert(
          await undoNamed("相机").evaluate((b) => {
            const r = b.getBoundingClientRect();
            return b.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
        );
        if (dir)
          await p.screenshot({ path: dir + "/" + theme + "-scrolled.png" });
        await undoNamed("耳机").tap();
        await p.locator(".card").filter({ hasText: "耳机" }).waitFor();
        assert.equal(
          await p.locator(".card").filter({ hasText: "手表" }).count(),
          0,
        );
      }
      await tap("收起通知");
      await p.waitForTimeout(420);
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
    if (width === 320) {
      const label = notice.locator(".noticeText");
      const hitUndo = async () =>
        assert(
          await btn("撤销").evaluate((b) => {
            const r = b.getBoundingClientRect();
            return b.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
        );
      await hitUndo();
      const r = await label.boundingBox();
      await scrollUp(r);
      assert(
        await label.evaluate(
          (el) =>
            el.scrollTop > 0 &&
            el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
        ),
      );
      await hitUndo();
    }
    if (dir) await p.screenshot({ path: dir + "/" + theme + width + ".png" });
    await tap(width === 390 ? "撤销删除" : "撤销");
    await p.locator(".card").first().waitFor();
    await p.waitForTimeout(500);
    await tap("账本");
    await tap("极速记一笔");
    await p.getByRole("dialog", { name: "极速记一笔" }).waitFor();
    await p.reload();
    await reveal(p);
    await p
      .locator(".card")
      .filter({ hasText: width === 412 ? "耳机" : four ? "手表" : single })
      .waitFor();
    assert.equal(
      await p.locator(".card").count(),
      width === 412 ? 3 : four ? 2 : 1,
    );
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
