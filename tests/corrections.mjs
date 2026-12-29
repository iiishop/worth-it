import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const failures = [];
async function scenario(
  name,
  run,
  width = 390,
  height = width === 320 ? 480 : 844,
) {
  const p = await browser.newPage({
    viewport: { width, height },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(3500);
  const button = (n) => p.getByRole("button", { name: n, exact: true }).last();
  const click = async (...names) => {
    for (const n of names) await button(n).click();
  };
  try {
    await p.clock.setFixedTime(new Date(2026, 5, 10, 14));
    await p.goto(server.resolvedUrls.local[0]);
    await reveal(p);
    await button("新增记录").waitFor();
    await run(p, click, button);
    console.log(name, "passed");
  } catch (e) {
    console.error(name, e.message);
    failures.push(name);
  } finally {
    await p.close();
  }
}
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    await scenario(
      "ledger title and scene at " + width,
      async (p, click) => {
        await click("账本");
        for (const meal of ["午餐", "晚餐"]) {
          await click("极速记一笔", meal, "1", "8", "记一笔");
          await p.locator(".entry").filter({ hasText: meal }).waitFor();
        }
        const detail = p.locator(".detail");
        const check = async (meal, step) => {
          await detail.locator("h1").waitFor();
          await p.locator(".sheet").waitFor({ state: "detached" });
          await p.waitForTimeout(350);
          const result = await detail.evaluate((el) => {
            const header = el.querySelector("header").getBoundingClientRect();
            const title = el.querySelector("h1");
            const scene = el.querySelector("section small");
            const bounds = [title, scene].map((text) => {
              const range = document.createRange();
              range.selectNodeContents(text);
              const rect = range.getBoundingClientRect();
              return (
                rect.top >= header.bottom &&
                rect.left >= 0 &&
                rect.right <= innerWidth &&
                rect.bottom <= innerHeight
              );
            });
            return [
              title.textContent,
              scene.textContent.split(" · ")[0],
              ...bounds,
            ];
          });
          assert.deepEqual(result, [meal, meal, true, true]);
          if (process.env.SCREENSHOTS)
            await p.screenshot({
              path: process.env.SCREENSHOTS + "/" + width + "-" + step + ".png",
            });
        };
        for (const [meal, entry] of [
          ["晚餐", "receipt"],
          ["午餐", "list"],
        ]) {
          if (entry === "receipt") await click("查看");
          else await p.locator(".entry").filter({ hasText: meal }).click();
          await check(meal, entry);
          await click("编辑");
          await p.locator('input[name="paid"]').fill("19");
          await click("记一笔");
          await check(meal, entry + "-edited");
          assert.match(await detail.locator(".display").innerText(), /19\.00/);
          await click("返回");
          await detail.waitFor({ state: "detached" });
        }
        await p.addStyleTag({
          content: "html{font-size:200%!important;--top:32px!important}",
        });
        await p.locator(".entry").filter({ hasText: "午餐" }).click();
        await check("午餐", "large-detail");
      },
      width,
      height,
    );
  }
  await scenario(
    "detail enters and exits once without hiding the card",
    async (p, click) => {
      await click("新增记录");
      await click("记好物");
      await p.locator("input[name=name]").fill("合成耳机");
      await p.locator("input[name=paid]").fill("68");
      await click("保存");
      await p.locator(".sheet").waitFor({ state: "detached" });
      await p.emulateMedia({ reducedMotion: "no-preference" });
      await p.waitForTimeout(450);
      for (let pass = 0; pass < 2; pass++) {
        const frames = await p.evaluate(async () => {
          const card = document.querySelector(".card");
          const start = card.getBoundingClientRect();
          const frames = [];
          const frame = () =>
            new Promise((resolve) => requestAnimationFrame(resolve));
          card.click();
          for (let i = 0; i < 150; i++) {
            await frame();
            const panel = document.querySelector(".detail");
            if (!panel) break;
            const box = card.getBoundingClientRect();
            const visible = (el) =>
              getComputedStyle(el).visibility === "visible" &&
              Number(getComputedStyle(el).opacity) === 1;
            const style = getComputedStyle(panel);
            frames.push({
              exit: panel.parentElement.inert,
              opacity: Number(style.opacity),
              card:
                visible(card) &&
                visible(card.querySelector(".cover")) &&
                visible(card.querySelector(".title")),
              shift: Math.abs(box.x - start.x) + Math.abs(box.y - start.y),
              body:
                visible(panel.querySelector("h1")) &&
                visible(panel.querySelector(".stack")),
            });
            if (i === 38)
              document.querySelector(".detail header button").click();
          }
          return frames;
        });
        const exit = frames.findIndex((f) => f.exit);
        assert.ok(exit > 0 && frames.length < 150);
        assert.ok(frames.every((f) => f.card && f.body && f.shift < 1));
        assert.equal(frames[exit - 1].opacity, 1);
        for (let i = 1; i < frames.length; i++) {
          const delta = frames[i].opacity - frames[i - 1].opacity;
          assert.ok(frames[i].exit ? delta <= 0.001 : delta >= -0.001);
        }
        console.log(
          "detail frames",
          frames.length,
          "max shift",
          Math.max(...frames.map((f) => f.shift)),
        );
      }
    },
  );
  await scenario("two-finger release", async (p, click, button) => {
    await click("账本", "极速记一笔", "午餐");
    await p.keyboard.type("12345678");
    const del = button("退格");
    const { x, y } = await del.boundingBox();
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, ids) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: ids.map((id) => ({
          x: x + 10 + (id - 1) * 42,
          y: y + 23,
          id,
        })),
      });
    await touch("touchStart", [1]);
    await p.waitForTimeout(160);
    await touch("touchStart", [1, 2]);
    await p.waitForTimeout(120);
    await touch("touchEnd", []);
    await p.waitForTimeout(100);
    const read = () => p.locator(".readout button").innerText();
    const before = await read();
    assert.match(before, /^1234567/);
    await p.waitForTimeout(1050);
    assert.equal(await read(), before);
    await del.click();
    assert.equal(await read(), before.slice(0, -1));
    await touch("touchStart", [1]);
    await p.waitForTimeout(580);
    await touch("touchEnd", []);
    const end = await read();
    assert.ok(end.length < before.length - 1);
    await p.waitForTimeout(300);
    assert.equal(await read(), end);
  });
  await scenario(
    "undo current deletion, then previous entry",
    async (p, click) => {
      await click("账本", "极速记一笔", "早餐", "8", "记一笔");
      await p.locator(".entry").waitFor();
      await click(
        "极速记一笔",
        "午餐",
        "0",
        ".",
        "1",
        "+",
        "0",
        ".",
        "2",
        "记一笔",
      );
      const meal = p.locator(".entry").filter({ hasText: "午餐" });
      await meal.click();
      await click("更多", "删除");
      await meal.waitFor({ state: "detached" });
      await p.locator(".receipts").waitFor();
      assert.match(await p.locator(".receipts").innerText(), /已删除.*午餐/);
      await click("撤销");
      await meal.waitFor();
      await click("撤销");
      await p
        .locator(".entry")
        .filter({ hasText: "早餐" })
        .waitFor({ state: "detached" });
      assert.match(await meal.innerText(), /0.30/);
      await click("极速记一笔", "晚餐", "4", "记一笔");
      const dinner = p.locator(".entry").filter({ hasText: "晚餐" });
      await dinner.click();
      await click("编辑");
      await p.locator('input[name="paid"]').fill("7");
      await click("记一笔", "返回");
      await dinner.filter({ hasText: "7.00" }).waitFor();
      assert.equal(
        await p.getByRole("button", { name: "撤销", exact: true }).count(),
        0,
      );
    },
  );
  await scenario("owner invalidates category", async (p, click) => {
    await click("账本", "极速记一笔", "午餐", "8", "记一笔");
    await p.locator(".entry").waitFor();
    await click("极速记一笔", "日用品", "送女朋友", "5", "记一笔");
    await p.locator(".entry").nth(1).waitFor();
    await click("统计", "总账视角");
    const other = p.locator(".living button.line").filter({ hasText: "其他" });
    const spend = p
      .locator(".living section")
      .last()
      .locator(".between .sr-only")
      .first();
    await other.click();
    if (process.env.SCREENSHOTS) {
      await p.waitForTimeout(360);
      await p.screenshot({
        path: process.env.SCREENSHOTS + "/selected-category.png",
      });
    }
    assert.equal(await spend.textContent(), "¥8.00");
    await click("物品", "筛选与排序", "送女朋友", "应用", "统计");
    assert.equal(await spend.textContent(), "¥5.00");
  });
  await scenario(
    "batch contribution and live reduced motion",
    async (p, click, button) => {
      for (const [kind, name, date, amount, save] of [
        ["好物", "耳机", "2026-05-01", "400", "保存"],
        ["消耗", "洗手液", "2026-06-06", "10", "保存消耗品"],
      ]) {
        await click(kind, "新增记录");
        await click(kind === "消耗" ? "消耗品" : "记好物");
        if (kind === "消耗")
          await p.locator('.sheet[aria-label="新建储值额度池"]').waitFor({ state: "detached" });
        for (const [key, value] of Object.entries({ name, date, paid: amount }))
          await p.locator("input[name=" + key + "]").fill(value);
        await click(save);
        // The pool chooser and editor may both be exiting at this point.
        await p.waitForFunction(() => !document.querySelector(".sheet"));
      }
      await click("统计");
      await p.emulateMedia({ reducedMotion: "no-preference" });
      await click("总账视角");
      await p.emulateMedia({ reducedMotion: "reduce" });
      const sample = () =>
        p.evaluate(() =>
          [...document.querySelectorAll(".startup-chart i,.histogram i")].map(
            (el) => [
              el.getBoundingClientRect().width,
              el.getBoundingClientRect().height,
            ],
          ),
        );
      await p.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r())),
          ),
      );
      const frame = await sample();
      await p.waitForTimeout(450);
      assert.deepEqual(await sample(), frame);
      await p.locator(".startup-row").filter({ hasText: "消耗品" }).click();
      const row = p.locator(".startup-sources article");
      assert.match(await row.innerText(), /首次估算.*10\.00 ÷ 30 天/);
      assert.match(await row.innerText(), /0\.33/);
      await click("返回总账");
      const daily = p.locator(".sunrise .display .sr-only");
      assert.equal(await daily.textContent(), "¥1.04");
      await click("统计筛选", "本年", "应用");
      const category = p
        .locator(".living button.line")
        .filter({ hasText: "其他" });
      await category.click();
      assert.ok(await category.locator("svg").count());
      await click("清除分类筛选");
      assert.equal(await category.getAttribute("aria-pressed"), "false");
    },
  );
  await scenario(
    "large quick amount and receipt",
    async (p, click, button) => {
      await click(
        "筛选与排序",
        "我的",
        "应用",
        "极速记一笔",
        "咖啡奶茶",
        "送女朋友",
      );
      await p.addStyleTag({ content: "html{font-size:200%!important}" });
      await p.keyboard.type("1234567890.12");
      const wheel = p.locator(".readout .wheel");
      assert.ok(
        await wheel.evaluate(
          (el) =>
            getComputedStyle(el).fontSize ===
              getComputedStyle(el.lastElementChild).fontSize &&
            el.scrollWidth <= el.clientWidth + 1,
        ),
      );
      await click("记一笔");
      await button("撤销").waitFor();
      await p.locator(".sheet").waitFor({ state: "detached" });
      await p.waitForTimeout(350);
      const toast = p.locator(".toast .grow");
      assert.match(await toast.innerText(), /送女朋友.*不在当前筛选中/s);
      assert.ok(
        await toast.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().top >= 0,
        ),
      );
      if (process.env.SCREENSHOTS)
        await p.screenshot({
          path: process.env.SCREENSHOTS + "/large-receipt.png",
        });
      await click("撤销");
    },
    320,
  );
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
  await server.close();
}
