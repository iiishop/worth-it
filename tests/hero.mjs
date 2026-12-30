import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";
import { seedGallery } from "./seedGallery.mjs";

// Sample effective opacity, including the flight's inherited exit fade.
async function finishFade(page, id, reverse = false) {
  const card = page.locator(`.card[data-item-id="${id}"]`);
  await card.evaluate((el) =>
    scrollBy(0, el.getBoundingClientRect().top - 380),
  );
  await page.waitForTimeout(220);
  const start = await card.boundingBox();
  await page.evaluate(() => {
    window.finishFrames = [];
    const opacity = (node) => {
      if (!node || getComputedStyle(node).visibility !== "visible") return 0;
      let value = 1;
      for (; node; node = node.parentElement)
        value *= +getComputedStyle(node).opacity;
      return value;
    };
    function sample(t) {
      const panel = document.querySelector(".detail");
      if (panel) {
        const canvas = panel.querySelector('[aria-label="卡面材质"]');
        const button = [...panel.querySelectorAll("button")].find(
          (el) => el.textContent === "卡面工艺",
        );
        window.finishFrames.push({
          t,
          exit: panel.parentElement.inert,
          flying: panel.hasAttribute("data-flight"),
          mounted: !!canvas,
          material: opacity(canvas),
          button: opacity(button),
          photo: opacity(panel.querySelector(".cover img")),
        });
      }
      if (panel || !window.finishFrames.length) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await card.tap();
  if (reverse)
    await page.waitForFunction(() => window.finishFrames.length >= 5);
  else
    await page.waitForFunction(
      () => window.finishFrames.at(-1)?.material === 1,
    );
  if (reverse) await page.keyboard.press("Escape");
  else
    await page.getByRole("button", { name: "返回", exact: true }).last().tap();
  await page.locator(".detail").waitFor({ state: "detached" });
  const rows = await page.evaluate(() => window.finishFrames);
  assert.deepEqual(await card.boundingBox(), start);
  assert.ok(
    rows.length &&
      rows.every((r) => r.photo === 1 && (!r.flying || r.exit || !r.mounted)),
  );
  if (reverse) assert.ok(rows.every((r) => !r.mounted && !r.button));
  else
    for (const key of ["material", "button"]) {
      assert.ok(rows.some((r) => !r.exit && r[key] === 1));
      for (const exit of [false, true]) {
        const run = rows.filter((r) => r.exit === exit).map((r) => r[key]);
        assert.ok(
          run.some((x) => x > 0 && x < 1),
          JSON.stringify({ key, exit, run }),
        );
        assert.ok(
          run.every((v, i) => !i || (exit ? v <= run[i - 1] : v >= run[i - 1])),
        );
      }
      assert.equal(rows.at(-1)[key], 0);
    }
  return rows;
}
// Only visible days travel. A price in the same slot stays a caption.
async function checkDays(page, id, reverse) {
  const card = page.locator(`.card[data-item-id="${id}"]`);
  await card.evaluate((el) =>
    scrollBy(0, el.getBoundingClientRect().top - 320),
  );
  await page.waitForTimeout(200);
  const origin = await card
    .locator(".cardSub span:visible")
    .first()
    .boundingBox();
  await page.evaluate(() => {
    window.daysRun = [];
    const sample = () => {
      const panel = document.querySelector(".detail");
      if (panel?.hasAttribute("data-flight")) {
        const days = panel.querySelector(
          '[data-anchor="days"][data-flight-target]',
        );
        const box = days?.getBoundingClientRect();
        const amount = panel
          .querySelector('[data-anchor="metric"]')
          .getBoundingClientRect();
        window.daysRun.push({
          x: box?.x,
          y: box?.y,
          exit: panel.parentElement.inert,
          overlap:
            box && Math.min(box.bottom - amount.top, amount.right - box.left),
          caption: !!panel.parentElement.querySelector(
            ".cardSub[data-caption]",
          ),
        });
      }
      if (panel || !window.daysRun.length) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await card.tap();
  const detail = page.locator(".detail");
  if (reverse) await page.waitForFunction(() => window.daysRun.length >= 5);
  else await page.waitForTimeout(550);
  const target = await detail.locator('[data-anchor="days"]').boundingBox();
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "detached" });
  const rows = await page.evaluate(() => window.daysRun);
  assert.ok(rows.length && rows.every((r) => !r.caption && r.x != null));
  assert.ok(
    rows.every((r) => r.overlap < 1),
    JSON.stringify(rows),
  );
  for (const exit of [false, true]) {
    const run = rows.filter((r) => r.exit === exit);
    const endpoint = exit ? run.at(-1) : run[0];
    assert.ok(Math.hypot(endpoint.x - origin.x, endpoint.y - origin.y) < 1);
    assert.ok(
      run.some(
        (r) => Math.abs(r.x - origin.x) > 1 && Math.abs(r.x - target.x) > 1,
      ),
    );
  }
  assert.deepEqual(
    await card.locator(".cardSub span:visible").first().boundingBox(),
    origin,
  );
}

// Sample the painted text, including both the short run and the real amount.
// Check each direction at the exact list position the user tapped.
async function handoff(page, scale, id, top, scroll, reverse = false) {
  const card = page.locator('.card[data-item-id="' + id + '"]');
  await card.evaluate(
    (el, y) => scrollBy(0, el.getBoundingClientRect().top - y),
    top,
  );
  await page.waitForTimeout(180);
  const actualTop = (await card.boundingBox()).y;
  assert.ok(Math.abs(actualTop - top) < 1);
  await page.evaluate((reversing) => {
    window.handoff = [];
    window.earlyCanvas = false;
    function sample(t) {
      const el = document.querySelector(".detail");
      const layer = el?.parentElement;
      if (el?.hasAttribute("data-flight")) {
        const box = (n) => {
          if (!n) return null;
          const r = n.getBoundingClientRect();
          return [r.x, r.y, r.right, r.bottom, +getComputedStyle(n).opacity];
        };
        const captions = {};
        if ((!layer.inert || reversing) && el.querySelector("canvas"))
          window.earlyCanvas = true;
        for (const n of layer.querySelectorAll("[data-caption]")) {
          const key = n.classList[0];
          captions[key] = box(n);
        }
        const amount = layer.querySelector(
          ":scope > span:not([data-caption]):not([data-short-title])",
        );
        window.handoff.push({
          t,
          exit: layer.inert,
          scroll: el.scrollTop,
          captions,
          amount: box(amount),
          days: box(
            el.querySelector('[data-anchor="days"][data-flight-target]'),
          ),
          photo: box(el.querySelector("[data-flight-target].cover")),
          fullTitle: box(el.querySelector("h1[data-flight-target] > span")),
          title: box(layer.querySelector("[data-short-title]")),
          target: box(
            el.querySelector("[data-flight-target][data-anchor=metric]"),
          ),
        });
      }
      if (el || !window.handoff.length) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }, reverse);
  await card.tap();
  if (reverse)
    await page.waitForFunction(
      () =>
        document.querySelector("[data-flight] .cover")?.getBoundingClientRect()
          .top < 285,
    );
  else await page.waitForTimeout(450);
  if (scroll === "touch") {
    const c = await page.context().newCDPSession(page);
    const swipe = (type, y) =>
      c.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y ? [{ x: 175, y }] : [],
      });
    await swipe("touchStart", 710);
    for (let y = 690; y >= 290; y -= 20) {
      await swipe("touchMove", y);
      await page.waitForTimeout(22);
    }
    await page.waitForTimeout(250);
    await swipe("touchEnd");
    await c.detach();
  } else if (scroll) {
    await page.mouse.move(180, 530);
    await page.mouse.wheel(0, scroll);
  }
  if (scroll) await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.locator(".detail").waitFor({ state: "detached" });
  const rows = await page.evaluate(() => window.handoff);
  assert.equal(await page.evaluate(() => window.earlyCanvas), false);
  const returning = rows.filter((r) => r.exit);
  const last = returning.at(-1);
  const label = JSON.stringify({ scale, id, top, scroll, reverse });
  assert.ok(last?.amount && last.target, label);
  if (scroll === "touch" || scroll >= 380) {
    assert.ok(last.captions.title && last.captions.cover && !last.title, label);
  }
  if (scroll === "touch")
    assert.ok(last.scroll > 375 && last.scroll < 448, label);
  else assert.equal(last.scroll, scroll, label);
  if (id === 25 && (scale === 100 || last.days)) {
    assert.ok(last.days && !last.captions.cardSub, label);
    const days = await card
      .locator(".cardSub span:visible")
      .first()
      .boundingBox();
    assert.ok(
      Math.hypot(last.days[0] - days.x, last.days[1] - days.y) < 1,
      label,
    );
  } else assert.ok(last.captions.cardSub, label);
  if (id === 25) assert.ok(last.captions.cardExchange, label);
  for (const [name, rect] of Object.entries(last.captions)) {
    assert.ok(rect[4] > 0.95, label + " late " + name);
    assert.ok(
      returning.some(
        (r) => r.captions[name]?.[4] > 0 && r.captions[name][4] < 0.95,
      ),
      label + " missing fade " + name,
    );
  }
  for (const r of rows)
    for (const [name, c] of Object.entries(r.captions)) {
      for (const m of [
        r.amount,
        r.title,
        r.target,
        r.photo,
        r.fullTitle,
        r.days,
      ]) {
        if (!m || c[4] <= 0 || m[4] <= 0) continue;
        const dx = Math.min(c[2], m[2]) - Math.max(c[0], m[0]);
        const dy = Math.min(c[3], m[3]) - Math.max(c[1], m[1]);
        assert.ok(
          dx <= 0.5 || dy <= 0.5,
          JSON.stringify({ label, name, c, m, dx, dy, scroll: r.scroll }),
        );
      }
    }
  return { scale, id, top, scroll, reverse, rows };
}
const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch();
const viewport = { width: 390, height: 844 };
const dir = process.env.HERO_VIDEO;
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({
      isMobile: true,
      hasTouch: true,
      viewport,
      ...(dir && { recordVideo: { dir, size: viewport } }),
    });
    page.setDefaultTimeout(4500);
    await page.route("https://example.invalid/**", (r) =>
      r.fulfill({ status: 403 }),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    await page.locator(".dock").waitFor();
    await seedGallery(page, 40, true);
    const detail = page.locator(".detail");
    const closed = () => detail.waitFor({ state: "detached" });
    const back = () => page.keyboard.press("Escape");
    const frames = [];
    await page.waitForTimeout(600);
    frames.push(await finishFade(page, 22));
    frames.push(await finishFade(page, 22, true));
    // Exercise wide amounts beside the days run in both columns.
    await checkDays(page, 20, false);
    await checkDays(page, 23, false);
    await checkDays(page, 23, true);
    for (const scale of [100, 200]) {
      await page.evaluate(
        ([theme, scale]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.style.fontSize = scale + "%";
        },
        [theme, scale],
      );
      await page.waitForTimeout(450);
      for (const [id, y, scroll, reverse] of scale === 100
        ? [
            [22, 320, 400],
            [22, 320, "touch"],
            [22, 320, 380],
            [22, 320, 430],
            [22, 320, 304],
            [22, 510, 0],
            [22, 510, 0, true],
            [25, 320, 400],
          ]
        : [
            [22, 320, 450],
            [25, 320, 0],
            [22, 510, 0, true],
          ]) {
        frames.push(await handoff(page, scale, id, y, scroll, reverse));
      }
      for (const id of scale === 200 ? [22, 23, 14, 24] : [22, 23, 14]) {
        const card = page.locator('.card[data-item-id="' + id + '"]');
        // Start the shorter landscape card low enough to exercise upward travel.
        const top = id === 22 && scale === 100 ? 390 : 320;
        await card.evaluate(
          (el, y) => scrollBy(0, el.getBoundingClientRect().top - y),
          top,
        );
        await page.waitForTimeout(400);
        const original = await card.boundingBox();
        const start = await card.evaluate((el) => {
          const rect = (node) => {
            if (!node) return null;
            const { x, y, width, height } = node.getBoundingClientRect();
            return [x, y, width, height];
          };
          const anchors = (host) =>
            ["photo", "title", "metric"].map((k) =>
              rect(host.querySelector('[data-anchor="' + k + '"]')),
            );
          window.samples = [];
          window.violations = [];
          window.checkGeometry = (panel) => {
            if (!panel.hasAttribute("data-flight")) return;
            const cover = panel.querySelector(".cover").getBoundingClientRect();
            const title = panel.querySelector("h1").getBoundingClientRect();
            const full = panel.querySelector("h1 > span");
            const small = panel.querySelector(".dailyPair small");
            const amount = panel.querySelector('[data-anchor="metric"]');
            const short =
              panel.parentElement.querySelector("[data-short-title]");
            const shell = document
              .querySelector(".flightSurface")
              .getBoundingClientRect();
            const record = (message) => window.violations.push(message);
            if (
              cover.bottom > title.top + 0.25 &&
              cover.right > title.left - 9.5
            )
              record("cover crosses title");
            if (
              +getComputedStyle(full).opacity > 0 &&
              [...full.getClientRects()].some(
                (box) => box.right > Math.min(innerWidth, shell.right) + 0.25,
              )
            )
              record("full title clipped");
            if (
              short &&
              +getComputedStyle(short).opacity > 0 &&
              +getComputedStyle(full).opacity > 0
            ) {
              const smallSize =
                (parseFloat(getComputedStyle(short).fontSize) *
                  short.getBoundingClientRect().width) /
                parseFloat(getComputedStyle(short).width);
              const largeSize =
                (parseFloat(getComputedStyle(full).fontSize) * title.width) /
                parseFloat(getComputedStyle(panel.querySelector("h1")).width);
              if (Math.abs(smallSize - largeSize) > 0.25)
                record("mismatched title runs");
            }
            if (
              amount &&
              +getComputedStyle(small).opacity > 0 &&
              small.getBoundingClientRect().bottom >
                amount.getBoundingClientRect().top + 1
            )
              record("label crosses amount");
            if (
              getComputedStyle(panel).clipPath === "none" &&
              +getComputedStyle(panel.querySelector("header")).opacity > 0
            )
              record("unclipped header");
          };
          function sample(t) {
            const panel = document.querySelector(".detail");
            if (panel) window.checkGeometry(panel);
            if (panel)
              window.samples.push([
                t,
                ...anchors(panel),
                +getComputedStyle(panel.querySelector("header")).opacity,
                +getComputedStyle(document.querySelector("main")).opacity,
                +getComputedStyle(panel.querySelector(".costFacts")).opacity *
                  +getComputedStyle(panel.querySelector(".stack")).opacity,
                rect(document.querySelector(".flightSurface")),
                document.body.style.overflow,
              ]);
            if (panel || !window.samples.length) requestAnimationFrame(sample);
          }
          requestAnimationFrame(sample);
          return anchors(el);
        });
        await card.tap();
        await page.waitForTimeout(500);
        const mid = await page.evaluate(() => window.samples.length);
        await page
          .getByRole("button", { name: "返回", exact: true })
          .last()
          .tap();
        await closed();
        const samples = await page.evaluate(() => window.samples);
        frames.push({ scale, id, start, mid, samples });
        assert.deepEqual(
          await page.evaluate(() => [...new Set(window.violations)]),
          [],
        );
        const end = samples[mid - 1];
        if (id === 22) assert.ok(Math.abs(original.y - top) < 1);
        assert.ok(Math.abs((await card.boundingBox()).y - original.y) < 1);
        for (const k of [1, 2, 3]) {
          if (k === 3 && id === 14) {
            assert.equal(end[k], null);
            continue;
          }
          if (k === 3 && id === 24) {
            assert.ok(samples.every((f) => f[k][1] >= viewport.height));
            continue;
          }
          const from = start[k - 1][1],
            to = end[k][1];
          if (k === 3 && id === 22)
            assert.equal(Math.sign(to - from), scale === 100 ? -1 : 1);
          const progress = samples.map((f) => (f[k][1] - from) / (to - from));
          for (const [run, sign] of [
            [progress.slice(0, mid), 1],
            [progress.slice(mid), -1],
          ]) {
            assert.ok(
              run.some((p) => p > 0.1 && p < 0.9),
              JSON.stringify({ id, scale, k, from, to, run }),
            );
            assert.ok(
              run.every((p, i) => !i || sign * (p - run[i - 1]) >= -0.04),
              JSON.stringify({ scale, id, k, from, to, sign, run }),
            );
          }
          assert.ok(progress.at(-1) < 0.05);
        }
        assert.ok(samples.some((f) => f[4] < 0.1 && f[5] < 1));
        assert.ok(samples.some((f) => f[4] > f[6] && f[6] < 1));
        assert.ok(samples.every((f) => !f[8]));
        assert.ok(
          samples.some(
            (f) =>
              f[7] &&
              f[7][2] > original.width + 1 &&
              f[7][2] < viewport.width - 1,
          ),
        );
        assert.equal(await page.locator("[data-flight]").count(), 0);
      }
      // Return from a scrolled detail. Keep visible anchors, fade missing
      // source content, and never mask the entire card with an empty shell.
      const scrolled = page.locator('.card[data-item-id="22"]');
      await scrolled.evaluate((el) =>
        scrollBy(0, el.getBoundingClientRect().top - 320),
      );
      await page.waitForTimeout(350);
      for (const partial of [false, true]) {
        await scrolled.tap();
        await page.waitForTimeout(400);
        await detail.evaluate((el, partial) => {
          el.scrollTop = partial
            ? Math.ceil(
                el.querySelector(".cover").getBoundingClientRect().bottom,
              ) + 2
            : el.scrollHeight;
          window.returns = [];
          function sample() {
            if (!el.isConnected) return;
            const shell = document.querySelector(".flightSurface");
            const photo = el.parentElement.querySelector(
              '[data-caption="photo"]',
            );
            window.returns.push([
              !!shell,
              !!el.querySelector("h1[data-flight-target]"),
              photo ? +getComputedStyle(photo).opacity : null,
              +getComputedStyle(el.parentElement).opacity,
            ]);
            requestAnimationFrame(sample);
          }
          requestAnimationFrame(sample);
        }, partial);
        await back();
        await closed();
        const rows = await page.evaluate(() => window.returns);
        frames.push({ scale, partial, returns: rows });
        if (partial) {
          assert.ok(
            rows.some(
              ([shell, title, opacity]) =>
                shell && title && opacity > 0 && opacity < 1,
            ),
          );
          assert.ok(rows.some(([, , opacity]) => opacity > 0.9));
        } else {
          assert.ok(rows.every(([shell]) => !shell));
          assert.ok(rows.some((r) => r[3] > 0 && r[3] < 1));
        }
      }
    }
    if (dir)
      await writeFile(dir + "/" + theme + ".json", JSON.stringify(frames));
    const card = page.locator('.card[data-item-id="22"]');
    await card.evaluate((el) =>
      scrollBy(0, el.getBoundingClientRect().top - 320),
    );
    await page.waitForTimeout(400);
    await card.tap();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-flight] .cover")?.getBoundingClientRect()
          .top < 285,
    );
    await page.evaluate(() => {
      window.violations = [];
      function frame() {
        const panel = document.querySelector(".detail");
        if (!panel) return;
        window.checkGeometry(panel);
        requestAnimationFrame(frame);
      }
      frame();
    });
    const halfway = await detail.locator(".cover").boundingBox();
    await back();
    const reverse = await detail.locator(".cover").boundingBox();
    assert.ok(halfway.y > 74 && reverse.y > 74 && reverse.y < 337);
    await closed();
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    await card.tap();
    await page.waitForTimeout(450);
    await page.evaluate(() => scrollTo(0, 0));
    await back();
    await page.waitForFunction(() => {
      const panel = document.querySelector(".detail");
      const opacity = panel && +getComputedStyle(panel.parentElement).opacity;
      return opacity > 0 && opacity < 1 && !panel.hasAttribute("data-flight");
    });
    await closed();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await card.tap();
    await detail.waitFor();
    assert.equal(await page.locator("[data-flight]").count(), 0);
    assert.equal((await detail.locator(".cover").boundingBox()).y, 74);
    await back();
    await closed();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await card.tap();
    const tap = (name) =>
      page.getByRole("button", { name, exact: true }).last().tap();
    await tap("编辑");
    await page.locator('input[name="name"]').fill("已编辑耳机");
    await tap("保存");
    await page.locator(".editorHeader").waitFor({ state: "detached" });
    await tap("返回");
    await closed();
    assert.equal(await card.locator(".title").textContent(), "已编辑耳机");
    await card.tap();
    await page.waitForTimeout(400);
    await tap("更多");
    await tap("删除");
    assert.equal(await page.locator(".flightSurface").count(), 0);
    await closed();
    assert.equal(await card.count(), 0);
    assert.equal(
      await page
        .locator(
          "[data-flight],[data-flight-target],[data-flight-source],.flightSurface",
        )
        .count(),
      0,
    );
    await page.close();
    if (dir) await page.video().saveAs(dir + "/" + theme + ".webm");
    console.log(theme, "hero passed");
  }
} finally {
  await browser.close();
  await server.close();
}
