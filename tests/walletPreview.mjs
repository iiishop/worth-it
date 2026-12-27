import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "playwright";

// Read the frozen contract without checking its storage/migrations into main.
const ref = "0d9d2365dc6d03722b7d6539de4ac9a90a375ddd";
const sources = new Map();
for (const name of [
  "accounts",
  "accountModel",
  "cardArt",
  "orderScreenshotPrivacy",
]) {
  const dir =
    name === "accounts" || name === "accountModel" ? "domain" : "services";
  sources.set(
    name,
    execFileSync("git", ["show", ref + ":src/" + dir + "/" + name + ".ts"], {
      encoding: "utf8",
    }),
  );
}
sources.set(
  "nativeScreenshot",
  'export async function recognizeText(){return {ocrComplete:true,lines:[],imageLabels:[{label:"landscape"}]}}',
);
const server = await createServer({
  server: { hmr: false, host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "wallet-contract",
      enforce: "pre",
      resolveId(id, importer) {
        if (
          !id.startsWith("./walletContract/") &&
          !importer?.includes("/walletContract/")
        )
          return;
        const name = id.split("/").pop();
        if (sources.has(name))
          return process.cwd() + "/tests/walletContract/" + name + ".ts";
      },
      load(id) {
        if (id.includes("/walletContract/"))
          return sources.get(id.split("/").pop().slice(0, -3));
      },
      configureServer(server) {
        server.middlewares.use("/wallet-preview", (_, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end(
            '<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/tests/walletPreview.jsx"></script>',
          );
        });
      },
    },
  ],
  esbuild: { jsx: "automatic" },
});
await server.listen();
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ])
    for (const theme of ["dark", "light"]) {
      const page = await browser.newPage({
        viewport: { width, height },
        isMobile: true,
        hasTouch: true,
      });
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on("pageerror", (e) => {
        errors.push(e.message);
        console.error(e.message);
      });
      await page.addInitScript(
        (t) =>
          document.addEventListener(
            "DOMContentLoaded",
            () => (document.documentElement.dataset.theme = t),
          ),
        theme,
      );
      await page.goto(server.resolvedUrls.local[0] + "wallet-preview");
      const button = (name) => page.getByRole("button", { name });
      const face = page.locator(".wi-face").nth(1);
      const lines = page.locator(".wi-line");
      const body = page.locator(".wi-wallet");
      const layout = async () =>
        assert.deepEqual(
          await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                ".wi-wallet,.wi-line,.wi-face,dialog",
              ),
            ]
              .filter((e) => e.scrollWidth > e.clientWidth + 1)
              .map((e) => e.className),
          ),
          [],
        );
      const privateView = async () => {
        assert.doesNotMatch(await body.innerText(), /0623|¥|36,500/);
        assert.equal(await page.locator("img,canvas").count(), 0);
      };
      await button("显示金额").waitFor();
      await privateView();
      await button("显示金额").tap();
      await page.waitForFunction(() => !document.querySelector("img"));
      await layout();
      await body.evaluate((el) =>
        el.scrollTo({ top: 80, behavior: "instant" }),
      );
      const box = await face.boundingBox();
      await page.mouse.move(box.x + 40, box.y + 26);
      await page.mouse.down();
      await page.mouse.move(box.x + 120, box.y + 26, { steps: 4 });
      assert.notEqual(
        await face.locator(".wi-beam").evaluate((el) => el.style.transform),
        "",
      );
      await page.mouse.up();
      assert.equal(await face.getAttribute("aria-expanded"), "false");
      const anchor = await body.evaluate((el) => el.scrollTop);
      await face.evaluate((el) => {
        window.framesSeen = [];
        el.addEventListener(
          "click",
          () => {
            function sample() {
              window.framesSeen.push(el.getBoundingClientRect().top);
              if (window.framesSeen.length < 10) requestAnimationFrame(sample);
            }
            requestAnimationFrame(sample);
          },
          { once: true },
        );
      });
      await page.touchscreen.tap(box.x + 60, box.y + 26);
      await button("旅行").tap();
      assert.equal(await lines.count(), 5);
      assert.match(await lines.first().innerText(), /1.00%/);
      assert.match(await lines.nth(2).innerText(), /0.00%/);
      assert.match(await lines.nth(3).innerText(), /2.00%/);
      assert.match(await lines.last().innerText(), /3.00%/);
      assert.match(await body.innerText(), /42.00/);
      await page.evaluate(() => window.reprice(0));
      await page.getByText(/今日预计利息.*15\.00/).waitFor();
      await page.evaluate(() => window.omit(true));
      await page
        .getByText(/缺汇率/)
        .first()
        .waitFor();
      assert.match(await lines.last().innerText(), /GBP 36,500/);
      await layout();
      await page.waitForFunction(() => window.framesSeen.length === 10);
      assert.ok(
        new Set(await page.evaluate(() => window.framesSeen)).size > 2,
        "card moves across frames",
      );
      await button("换卡面").tap();
      const png = await page.evaluate(() => {
        const c = document.createElement("canvas");
        c.width = 500;
        c.height = 120;
        const ctx = c.getContext("2d");
        ctx.fillStyle = "teal";
        ctx.fillRect(0, 0, 500, 120);
        ctx.fillStyle = "pink";
        ctx.fillRect(260, 0, 240, 120);
        return c.toDataURL().split(",")[1];
      });
      await page.locator("input[type=file]").setInputFiles({
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await page.getByLabel("缩放").fill("2");
      await page.getByLabel("横向").fill("1");
      await button("应用卡面").tap();
      const photo = page.locator("img");
      await photo.waitFor();
      assert.deepEqual(
        await photo.evaluate(async (el) => {
          await el.decode();
          const c = document.createElement("canvas").getContext("2d");
          c.drawImage(el, 0, 0, 1, 1);
          return [
            el.naturalWidth,
            el.naturalHeight,
            c.getImageData(0, 0, 1, 1).data[0] > 240,
          ];
        }),
        [1140, 717, true],
      );
      assert.equal(await lines.count(), 5);
      await button("隐藏金额").tap();
      await privateView();
      await button("显示金额").tap();
      await button("换卡面").tap();
      await page
        .locator("input[type=file]")
        .setInputFiles({
          name: "again.png",
          mimeType: "image/png",
          buffer: Buffer.from(png, "base64"),
        });
      await page.locator("canvas").waitFor();
      assert.equal(
        await page.evaluate(() => {
          window.dispatchEvent(new Event("pagehide"));
          return document.querySelectorAll("canvas,img,dialog").length;
        }),
        0,
      );
      await button("显示金额").waitFor();
      await privateView();
      await button("显示金额").tap();
      await photo.waitFor();
      await button("换卡面").tap();
      await button("恢复默认").tap();
      await button("应用卡面").tap();
      await page.locator("dialog").waitFor({ state: "detached" });
      assert.equal(await photo.count(), 0);
      await page.keyboard.press("Escape");
      assert.equal(
        await face.evaluate((el) => el === document.activeElement),
        true,
      );
      assert.equal(await body.evaluate((el) => el.scrollTop), anchor);
      await face.evaluate((el) => el.click());
      await page.waitForTimeout(55);
      await face.evaluate((el) => el.click());
      await page.emulateMedia({ reducedMotion: "reduce" });
      await button("微信").tap();
      assert.equal(await lines.count(), 0);
      await button("收回卡片").tap();
      await face.tap();
      assert.equal(await lines.count(), 2);
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await button("显示金额").waitFor();
      await privateView();
      await page.evaluate(
        () => (document.documentElement.style.fontSize = "200%"),
      );
      await layout();
      await button("显示金额").tap();
      await button("旅行").tap();
      await layout();
      await button("收回卡片").tap();
      await layout();
      assert.deepEqual(errors, []);
      console.log(width, theme, "passed");
      await page.close();
    }
} finally {
  await browser.close();
  await server.close();
}
