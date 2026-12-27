import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, background } from "./reveal.mjs";
import { checkCash } from "./checkCash.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];

async function check(zone, stamp, date, time, width, price, light) {
  const page = await browser.newPage({
    timezoneId: zone,
    viewport: { width, height: width === 320 ? 480 : 844 },
    reducedMotion: light ? "no-preference" : "reduce",
  });
  page.setDefaultTimeout(5000);
  const tap = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.waitForTimeout(450);
      await page.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/" +
          width +
          "-" +
          (light ? "light" : "dark") +
          "-" +
          name +
          ".png",
      });
    }
  };
  // Shift the civil clock without freezing Motion's animation timeline.
  await page.addInitScript((start) => {
    const NativeDate = Date;
    const offset = start - NativeDate.now();
    window.Date = class extends NativeDate {
      static now() {
        return (
          NativeDate.now() +
          offset +
          Number(sessionStorage.getItem("advance") || 0)
        );
      }
      constructor(...args) {
        super(...(args.length ? args : [Date.now()]));
      }
    };
  }, Date.parse(stamp));
  await page.goto(url);
  await reveal(page);
  await tap("设置");
  if (light) await tap("浅色");
  await tap("周期扣费");
  await tap("记房租");
  await field("原币金额").fill(price);
  await field("本人承担（%）").fill("50");
  await field("首扣日").fill(date);
  await field("到期自动记账").check();
  await tap("保存计划");
  await page.getByText("撤销入账", { exact: true }).waitFor();
  await page.reload();
  await reveal(page);
  await tap("统计");
  await tap("总账视角");
  const living = page.locator(".living");
  const bar = living.locator(".livingBar");
  async function segment(fraction) {
    if (fraction !== 1)
      await page.waitForFunction(() => {
        const bar = document.querySelector(".livingBar");
        const meal = bar.querySelector("i").getBoundingClientRect();
        const fixed = bar.querySelector("span").getBoundingClientRect();
        return meal.height === 18 && Math.abs(meal.right - fixed.left) < 1;
      });
    const fixed = bar.locator(":scope > span");
    await fixed.scrollIntoViewIfNeeded();
    const part = await fixed.boundingBox(),
      box = await bar.boundingBox();
    assert.equal(part.height, 18);
    assert.ok(Math.abs(part.width - box.width * fraction) < 1);
    assert.ok(Math.abs(part.x + part.width - box.x - box.width) < 1);
    assert.match(
      await living.locator(".sunrise").innerText(),
      /按服务天数分摊/,
    );
  }
  await segment(1);
  await shot("fixed");
  if (width === 320) {
    await page.evaluate(
      () => (document.documentElement.style.fontSize = "32px"),
    );
    await living.getByRole("button", { name: /周期扣费 · 100%/ }).click();
    await living.getByText(/房租/).first().click();
    const detail = page.getByRole("dialog", { name: "流水详情" });
    await detail.getByText(/本人承担 50%/).waitFor();
    const amount = detail.locator(".flowDetailAmount");
    await page.waitForFunction(() => {
      const panel = document.querySelector(".sheet");
      return (
        panel &&
        panel.getBoundingClientRect().top < 120 &&
        getComputedStyle(panel.closest(".layer")).opacity === "1" &&
        Math.abs(
          new DOMMatrix(
            getComputedStyle(panel).transform === "none"
              ? undefined
              : getComputedStyle(panel).transform,
          ).m42,
        ) < 1
      );
    });
    await amount.scrollIntoViewIfNeeded();
    assert.equal(
      await amount.locator(".sr-only").textContent(),
      price === "600" ? "−¥300.00" : "−¥308.67",
    );
    await amount.locator(".wheelGroup").first().waitFor();
    assert(
      await amount.evaluate((el) =>
        [...el.querySelectorAll(".wheelGroup")].every(
          (g) =>
            g.getBoundingClientRect().right <=
            el.getBoundingClientRect().right + 1,
        ),
      ),
    );
    await shot("amount");
    await page.close();
    console.log(width, price, "signed amount and share passed");
    return;
  }
  await tap("物品");
  await tap("账本");
  for (const key of ["极速记一笔", "午餐", "1", "8", "记一笔"]) await tap(key);
  const island = page.locator(".islands .island").first();
  await island.waitFor();
  assert.equal(
    await island.evaluate((el) => getComputedStyle(el).backdropFilter),
    "none",
  );
  if (light) {
    const bar = island.locator(".islandTrack i");
    const changes = await bar.evaluate(async (el) => {
      let updates = 0;
      const observer = new MutationObserver(() => updates++);
      observer.observe(el, { attributes: true, attributeFilter: ["style"] });
      await new Promise((resolve) => setTimeout(resolve, 1600));
      observer.disconnect();
      return { updates, animations: el.getAnimations().length };
    });
    assert.equal(changes.animations, 0);
    assert(
      changes.updates >= 1 && changes.updates <= 2,
      JSON.stringify(changes),
    );
  }
  const meal = page.locator(".journal .entry").filter({ hasText: "午餐" });
  await meal.waitFor();
  assert.ok((await meal.innerText()).includes(time));
  await page.locator(".sheet").waitFor({ state: "detached" });
  for (const key of ["极速记一笔", "入账", "奖金", "2", "0", "记入账"])
    await tap(key);
  await page.locator(".journal .entry").filter({ hasText: "奖金" }).waitFor();
  await page.reload();
  await reveal(page);
  await tap("账本");
  await meal.waitFor();
  assert.equal(await page.locator(".journal .entry").count(), 3);
  await shot("journal");
  await tap("统计");
  await tap("总账视角");
  await checkCash(page, "¥318.00");
  await segment(10 / 28);
  await shot("mixed");
  await tap("物品");
  await tap("极速记一笔");
  await tap("午餐");
  const halo = await page.locator(".dock .add").evaluate((button) => {
    const style = getComputedStyle(button, "::before");
    return [
      style.animationIterationCount,
      style.animationPlayState,
      style.animationName,
    ];
  });
  assert.notEqual(halo[0], "infinite");
  assert.ok(halo[1] === "paused" || halo[2] === "none");
  await tap("5");
  await tap("收起");
  await page.locator(".sheet").waitFor({ state: "detached" });
  await page.evaluate(() => sessionStorage.setItem("advance", "86400000"));
  await background(page);
  await reveal(page);
  await tap("继续记一笔");
  await tap("记到 " + date);
  const submit = page.getByRole("button", { name: "记一笔", exact: true });
  const box = await submit.boundingBox();
  await submit.click();
  await page.locator(".saveGuard").waitFor();
  await page.waitForTimeout(350);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert(await page.locator(".journal").isVisible());
  await page
    .getByText(/已记午餐/)
    .first()
    .waitFor();
  await page.reload();
  await reveal(page);
  await tap("账本");
  if (date.endsWith("-31")) {
    await tap("选择月份");
    await page.getByRole("button", { name: /2026-03/ }).click();
  }
  await page
    .locator(".journal .entry")
    .filter({ hasText: "午餐" })
    .nth(1)
    .waitFor();
  assert.equal(
    await page.locator(".journal .entry").filter({ hasText: "午餐" }).count(),
    2,
  );
  await page.close();
  console.log(
    zone,
    date,
    time,
    "meal, bonus, reload, mixed and restored draft passed",
  );
}
async function narrowAndroid(height, scale, theme) {
  const page = await browser.newPage({
    viewport: { width: 320, height },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4500);
  await page.goto(url);
  await reveal(page);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  await button("账本").click();
  await page.evaluate(
    ({ scale, theme }) => {
      const root = document.documentElement;
      root.style.setProperty("--gesture-bottom", "48px");
      root.style.fontSize = scale + "%";
      root.dataset.theme = theme;
    },
    { scale, theme },
  );
  const touch = page.touchscreen;
  async function center(target) {
    await target.waitFor();
    const { x, y, width, height: h } = await target.boundingBox();
    assert(
      y >= 0 && y + h <= height - 42,
      JSON.stringify({ height, scale, y, h }),
    );
    return [x + width / 2, y + h / 2];
  }
  try {
    const session = await page.context().newCDPSession(page);
    const [x, y] = await center(page.locator(".dock .add"));
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await page.waitForTimeout(700);
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await page.waitForTimeout(100);
    const note = page.getByLabel("快捷备注");
    assert.equal(
      await note.evaluate((el) => el === document.activeElement),
      false,
      "release focused note",
    );
    await page.locator(".pad").waitFor();
    await note.tap();
    await note.fill("早");
    await button("完成备注").tap();
    await button("早餐").tap();
    await page.locator(".sheet").evaluate((el) => {
      for (const pane of [el, ...el.querySelectorAll(".quickFields")])
        pane.scrollTop = pane.scrollHeight;
    });
    const anchors = () =>
      Promise.all(["2", "0", "记一笔"].map((k) => center(button(k))));
    const before = await anchors();
    await touch.tap(...before[0]);
    await page.waitForTimeout(150);
    assert.deepEqual(await anchors(), before);
    await touch.tap(...before[1]);
    assert.equal(await page.locator(".readout button").innerText(), "20");
    assert.deepEqual(await anchors(), before);
    console.log(height, scale, theme, JSON.stringify(before));
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/pad-" +
          height +
          "-" +
          scale +
          "-" +
          theme +
          ".png",
      });
    await touch.tap(...before[1]);
    await touch.tap(...before[2]);
    const meal = page.locator(".journal .entry").filter({ hasText: "早餐" });
    await meal.first().waitFor();
    assert.equal(await meal.count(), 1);
    assert.match(await meal.innerText(), /200/);
    const undo = page.locator(".island button").filter({ hasText: "撤销" });
    await touch.tap(...(await center(undo)));
    await meal.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
}
try {
  for (const height of [592, 568, 480])
    for (const scale of [200, 175, 100])
      for (const theme of ["dark", "light"])
        await narrowAndroid(height, scale, theme);
  for (const light of [false, true]) {
    const args = light
      ? ["Europe/London", "2026-04-07T16:30:00Z", "2026-04-08", "00:30"]
      : ["Asia/Tokyo", "2026-03-31T15:30:00Z", "2026-03-31", "23:30"];
    await check(...args, 320, light ? "617.34" : "600", light);
    await check(...args, 390, "600", light);
  }
} finally {
  await browser.close();
  await server.close();
}
