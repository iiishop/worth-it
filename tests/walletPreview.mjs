import { preview } from "vite";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { reveal } from "./reveal.mjs";
import { installMarketBridge } from "./marketBridge.mjs";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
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
      if (process.env.WALLET_ONE && (width !== 390 || theme !== "dark")) {
        await page.close();
        continue;
      }
      await installMarketBridge(page);
      await page.goto(server.resolvedUrls.local[0]);
      await reveal(page);
      const button = (name) => page.getByRole("button", { name }).last();
      const tap = (name) => button(name).tap();
      await tap("设置");
      await page.evaluate(async (theme) => {
        const db = await new Promise((resolve) => {
          const r = indexedDB.open("WorthIt");
          r.onsuccess = () => resolve(r.result);
        });
        const tx = db.transaction(
          ["accounts", "pots", "potBalances", "fxCache", "settings"],
          "readwrite",
        );
        const settings = tx.objectStore("settings");
        const req = settings.get("app");
        req.onsuccess = () =>
          settings.put(
            { ...req.result, themeMode: theme, investmentsEnabled: true },
            "app",
          );
        const date = new Date().toISOString().slice(0, 10);
        for (const [currency, rateToBase] of [
          ["GBP", "9"],
          ["USD", "7"],
        ])
          tx.objectStore("fxCache").put({
            currency,
            baseCurrency: "CNY",
            rateToBase,
            date,
            checkedOn: date,
          });
        for (const [i, name] of ["晨光", "零钱", "微信"].entries()) {
          const id = String(i);
          tx.objectStore("accounts").add({
            id,
            order: i,
            name,
            type: ["debit", "cash", "ewallet"][i],
            themeToken: "metal",
            archived: false,
            isDefault: i === 0,
          });
          tx.objectStore("pots").add({
            accountId: id,
            id,
            name: "主余额",
            isPrimary: true,
            defaultApyBps: 0,
            interestMode: "none",
            order: 0,
          });
          tx.objectStore("potBalances").add({
            id,
            potId: id,
            balanceCents: 0,
            currency: "CNY",
            updatedAt: 0,
          });
        }
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = reject;
        });
        db.close();
      }, theme);
      const restart = async () => {
        await page.reload();
        await reveal(page);
        await page.evaluate(() => {
          const original = window.Capacitor.nativePromise;
          window.Capacitor.nativePromise = (p, m, a) =>
            m === "recognizeText"
              ? Promise.resolve({
                  ocrComplete: true,
                  imageLabels: [{ label: "landscape" }],
                  lines: [],
                })
              : original(p, m, a);
        });
        await tap("设置");
        await tap("账户与卡包");
        await page.locator(".wi-face").first().waitFor();
      };
      await restart();
      const fill = (name, v) => page.getByLabel(name).last().fill(v);
      const save = async () => {
        await tap(/^保存$/);
        await page.locator(".wi-form").waitFor({ state: "detached" });
      };
      await tap("添加账户");
      await page.getByLabel("账户类型").selectOption("digital_bank");
      await fill("账户名称", "星环");
      await fill("尾号", "0623");
      await fill("初始余额", "36500");
      await save();
      await tap("管理口袋");
      await fill("口袋名称", "活期");
      await page.getByLabel("计息方式").selectOption("daily_compound");
      await fill("默认年化", "1");
      await save();
      await tap("＋口袋");
      await fill("口袋名称", "旅行");
      await fill("初始余额", "36500");
      await save();
      for (const [code, rate] of [
        ["USD", "2"],
        ["GBP", "3"],
      ]) {
        await page
          .locator(".wi-pocket", { hasText: "旅行" })
          .locator("..")
          .getByRole("button", { name: "＋添加币种" })
          .tap();
        await page.locator(".wi-form select").selectOption(code);
        await fill("初始余额", "36500");
        await fill("独立年化", rate);
        await save();
      }
      await tap("收回卡片");
      await tap(/^管理$/);
      for (let i = 0; i < 2; i++) {
        await page
          .locator(".wi-management section")
          .filter({ hasText: "星环" })
          .getByText("上移")
          .tap();
        await page
          .locator(".wi-management section")
          .nth(2 - i)
          .filter({ hasText: "星环" })
          .waitFor();
      }
      await tap("取消");
      await restart();
      assert.equal(
        await page.locator("html").getAttribute("data-theme"),
        theme,
      );
      const shot = async (name) => {
        if (!process.env.SCREENSHOTS) return;
        await page.waitForTimeout(380);
        await page.screenshot({
          path:
            process.env.SCREENSHOTS +
            "/" +
            width +
            "-" +
            theme +
            "-" +
            name +
            ".png",
        });
      };
      await shot("stack");
      const face = page.locator(".wi-face").nth(1);
      const frames = await face.evaluate(async (card) => {
        const results = [];
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const amount = card.querySelector("strong");
        const origin = card.getBoundingClientRect().top;
        for (const phase of ["open", "close", "reverse"]) {
          const start = performance.now();
          let min = Infinity,
            count = 0,
            reversed = false;
          const toggle = () =>
            document.querySelector(".wi-wallet header button").click();
          if (phase === "close") toggle();
          else card.click();
          do {
            await frame();
            const a = amount.getBoundingClientRect(),
              b = card.getBoundingClientRect();
            min = Math.min(
              min,
              a.left - b.left,
              b.right - a.right,
              a.top - b.top,
              b.bottom - a.bottom,
            );
            count++;
            if (
              phase === "reverse" &&
              !reversed &&
              performance.now() - start > 65
            ) {
              toggle();
              reversed = true;
            }
          } while (performance.now() - start < 650);
          results.push({
            phase,
            min: Math.floor(min),
            count,
            restored:
              phase === "open" ||
              Math.abs(origin - card.getBoundingClientRect().top) < 1,
          });
        }
        return results;
      });
      console.log(width, theme, JSON.stringify(frames));
      assert.ok(
        frames.every((f) => f.count > 2 && f.min >= 0 && f.restored),
        "balance stays inside its card and returns to original slot",
      );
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
        assert.doesNotMatch(
          await page.locator("body").innerText(),
          /0623|¥|36,500/,
        );
        assert.equal(await page.locator("img,canvas").count(), 0);
      };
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
      await shot("pockets");
      assert.equal(
        await body.evaluate((el) => el.getBoundingClientRect().top),
        0,
      );
      await lines.last().tap();
      assert.match(await page.locator(".wi-form p").first().innerText(), /GBP/);
      await fill("独立年化", "0");
      assert.match(await page.locator(".wi-form output").innerText(), /15\.00/);
      await save();
      await page.getByText(/今日预计利息.*15\.00/).waitFor();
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
      await page.locator(".wi-editor input[type=file]").setInputFiles({
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await page.getByLabel("缩放").fill("2");
      const crop = page.getByLabel("卡面预览");
      await crop.scrollIntoViewIfNeeded();
      const rect = await crop.boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + 30, rect.y + rect.height / 2, {
        steps: 4,
      });
      await page.mouse.up();
      assert.ok(Number(await page.getByLabel("横向").inputValue()) > 0);
      await page.getByLabel("横向").fill("1");
      await button("应用卡面").tap();
      const photo = page.locator(".wi-face img");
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
      await shot("art");
      await button("隐藏金额").tap();
      await privateView();
      await button("显示金额").tap();
      await button("换卡面").tap();
      await page.locator(".wi-editor input[type=file]").setInputFiles({
        name: "again.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await page.locator(".wi-preview canvas").last().waitFor();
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
      await restart();
      await body.evaluate((el, top) => (el.scrollTop = top), anchor);
      const pos = await face.boundingBox();
      await page.touchscreen.tap(pos.x + 62, pos.y + 24);
      await photo.waitFor();
      await button("换卡面").tap();
      // Hold the second same-name image during native validation. A new
      // editor must be able to restore the default before that reply arrives.
      await page.locator(".wi-editor input[type=file]").setInputFiles({
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await page.getByLabel("缩放").fill("2");
      await page.evaluate(() => {
        const original = window.Capacitor.nativePromise;
        window.Capacitor.nativePromise = async (p, m, a) => {
          if (m === "recognizeText") {
            if (!window.releaseImage)
              await new Promise((resolve) => (window.releaseImage = resolve));
            else window.checkedCrop = true;
          }
          return original(p, m, a);
        };
      });
      await button("应用卡面").tap();
      await page.waitForFunction(() => !!window.releaseImage);
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await button("显示金额").tap();
      await button("换卡面").tap();
      await button("恢复默认").tap();
      await button("应用卡面").tap();
      await page.locator(".wi-editor").waitFor({ state: "detached" });
      await photo.waitFor({ state: "detached" });
      await page.evaluate(() => window.releaseImage());
      await page.waitForFunction(() => window.checkedCrop);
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
      assert.equal(await lines.count(), 1);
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
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await restart();
      await face.tap();
      await tap("旅行");
      await page.getByText(/今日预计利息.*15\.00/).waitFor();
      assert.equal(await photo.count(), 0);
      await tap("收回卡片");
      await tap(/^返回$/);
      await tap("物品");
      await tap("账本");
      await tap(/^卡包$/);
      await tap(/^返回$/);
      await tap("统计");
      await tap("净资产视角");
      await tap(/卡包余额/);
      await face.waitFor();
      await page.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const r = indexedDB.open("WorthIt");
          r.onsuccess = () => resolve(r.result);
        });
        const tx = db.transaction(
          ["fxCache", "accounts", "cardArt"],
          "readwrite",
        );
        tx.objectStore("fxCache").delete(["GBP", "CNY"]);
        const accounts = tx.objectStore("accounts").getAll();
        accounts.onsuccess = () =>
          tx.objectStore("cardArt").put({
            accountId: accounts.result.find((r) => r.name === "星环").id,
            image: "data:image/jpeg;base64,AAAA",
          });
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onabort = reject;
        });
        db.close();
      });
      await restart();
      await face.tap();
      await tap("旅行");
      await page
        .getByText(/缺汇率/)
        .first()
        .waitFor();
      assert.match(await lines.last().innerText(), /GBP 36,500/);
      assert.equal(await photo.count(), 0);
      assert.deepEqual(errors, []);
      console.log(width, theme, "passed");
      await page.close();
    }
} finally {
  await browser.close();
  await server.close();
}
