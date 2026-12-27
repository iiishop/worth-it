import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";
import { seedGallery } from "./seedGallery.mjs";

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
    await page.locator(".dock").waitFor();
    await seedGallery(page, 40, true);
    const detail = page.locator(".detail");
    const closed = () => detail.waitFor({ state: "detached" });
    const back = () => page.keyboard.press("Escape");
    const frames = [];
    for (const scale of [100, 200]) {
      await page.evaluate(
        ([theme, scale]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.style.fontSize = scale + "%";
        },
        [theme, scale],
      );
      await page.waitForTimeout(450);
      for (const id of scale === 200 ? [22, 23, 14, 24] : [22, 23, 14]) {
        const card = page.locator('.card[data-item-id="' + id + '"]');
        await card.evaluate((el) =>
          scrollBy(0, el.getBoundingClientRect().top - 320),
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
        if (id === 22) assert.ok(Math.abs(original.y - 320) < 1);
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
