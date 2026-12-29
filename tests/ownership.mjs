import { background } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const failures = [];
try {
  for (const source of ["salary", "background"]) {
    for (const mode of [
      "hold",
      "keyboard",
      "escape",
      "repeat",
      "portal",
      "earlyBack",
      "drag",
    ]) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: mode === "drag" ? "no-preference" : "reduce",
      });
      context.setDefaultTimeout(3500);
      const button = (p, name) =>
        p.getByRole("button", { name, exact: true }).last();
      const open = async () => {
        const p = await context.newPage();
        await p.goto(server.resolvedUrls.local[0]);
        await p.locator("main").waitFor();
        return p;
      };
      try {
        const a = await open();
        const tap = async (...ns) => {
          for (const n of ns) await button(a, n).click();
        };
        await tap("账本", "极速记一笔", "午餐", "5", "4", "3", "2");
        const amount = button(a, "清空金额");
        assert.equal(await amount.textContent(), "5432");
        const original = await amount.elementHandle();
        if (mode === "portal") await tap("记账币种 CNY");
        if (mode === "repeat") {
          await button(a, "退格").hover();
          await a.mouse.down();
          await a.waitForFunction((el) => el.textContent === "543", original);
        }
        if (mode === "drag") {
          const grip = a.locator(".sheet .handle");
          await grip.hover();
          const { x, y, width, height } = await grip.boundingBox();
          await a.mouse.down();
          await a.mouse.move(x + width / 2, y + height / 2 + 72, { steps: 5 });
          await a.waitForFunction(
            () =>
              new DOMMatrix(
                getComputedStyle(document.querySelector(".sheet")).transform,
              ).m42 > 0,
          );
        }
        let start;
        if (mode === "hold") {
          await button(a, "退格").hover();
          start = await a.evaluate(() => performance.now());
          await a.mouse.down();
        }
        if (source === "salary") {
          // Simulate a queued salary request while a draft owns the modal.
          await a.locator("main .payLink").evaluate((el) => el.click());
          await a.locator(".payPage").waitFor();
          if (["drag", "repeat", "hold"].includes(mode)) {
            await a.keyboard.press("Escape");
            await a.locator(".payPage").waitFor({ state: "detached" });
          }
        } else await background(a);
        if (mode === "drag") {
          await amount.waitFor();
          await a.mouse.move(196, 780);
          await a.mouse.up();
          await a.waitForTimeout(300);
          assert.equal(await amount.textContent(), "5432");
          assert.equal(
            await a
              .locator(".sheet")
              .evaluate(
                (el) => new DOMMatrix(getComputedStyle(el).transform).m42,
              ),
            0,
          );
          console.log(source, mode, "aborted");
        } else if (mode === "repeat") {
          const frozen = await original.textContent();
          assert.match(frozen, /^5(4(3)?)?$/);
          await a.waitForTimeout(550);
          await a.mouse.up();
          assert.equal(await amount.textContent(), frozen);
          await tap("清空金额", "5", "4", "3", "2");
          await button(a, "退格").hover();
          await a.mouse.down();
          await a.waitForFunction(
            (el) => el.textContent === "输入金额",
            original,
          );
          await a.mouse.up();
          await tap("8");
          await a.waitForTimeout(200);
          assert.equal(await amount.textContent(), "8");
          console.log(source, mode, "paused at", frozen, "normal hold passed");
        } else if (mode === "hold") {
          await a.mouse.up();
          const elapsed = (await a.evaluate(() => performance.now())) - start;
          assert.ok(elapsed < 450);
          await a.waitForTimeout(950);
          const value = await amount.textContent();
          console.log({ source, mode, elapsed, value });
          assert.equal(value, "5432");
        } else {
          if (source === "background")
            await a.locator("main .payLink").evaluate((el) => el.click());
          if (mode === "earlyBack") {
            await a.keyboard.press("Escape");
            await a.locator(".payPage").waitFor({ state: "detached" });
            assert.equal(await amount.textContent(), "5432");
            console.log(source, mode, "draft resumed");
            continue;
          }
          const field = a.getByLabel("税后到手");
          await field.waitFor();
          const hit = await field.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return (
              document.elementFromPoint(
                b.x + b.width / 2,
                b.y + b.height / 2,
              ) === el
            );
          });
          const layers = () =>
            a
              .locator(".layer:not([inert])")
              .evaluateAll((els) => els.map((el) => el.innerText.slice(0, 14)));
          const before = await layers();
          assert.equal(before.length, 1);
          assert.equal(await a.locator(".fxPortal").count(), 0);
          if (mode === "keyboard") {
            await field.focus();
            const focused = await field.evaluate(
              (el) => el === document.activeElement,
            );
            await a.keyboard.press("7");
            const old = await original.textContent();
            const value = await field.inputValue();
            await a.keyboard.press("Escape");
            const interrupted = await a.evaluate(() => {
              if (!document.querySelector(".payPage")) return false;
              window.dispatchEvent(
                new KeyboardEvent("keydown", { key: "9", bubbles: true }),
              );
              return true;
            });
            await a.waitForTimeout(320);
            const recovered = (await amount.count())
              ? await amount.textContent()
              : null;
            console.log({
              source,
              mode,
              hit,
              before,
              focused,
              interrupted,
              old,
              value,
              recovered,
            });
            assert.equal(focused, true);
            assert.equal(value, "7");
            if (old !== null) assert.equal(old, "5432");
            assert.equal(recovered, "5432");
          } else {
            await a.keyboard.press("Escape");
            await a.waitForTimeout(320);
            console.log({ source, mode, hit, before, after: await layers() });
            assert.equal(await field.count(), 0);
            assert.equal(await original.textContent(), "5432");
          }
          assert.equal(hit, true);
          if (mode === "portal") {
            await a.getByRole("dialog", { name: "记账币种" }).waitFor();
            await a.waitForFunction(
              () => document.activeElement.closest(".fxPortal") !== null,
            );
            await a.keyboard.press("Escape");
            await a.locator(".fxPortal").waitFor({ state: "detached" });
          }
          await a.waitForFunction(
            () => document.activeElement.closest(".quick") !== null,
          );
          await a.keyboard.press("8");
          assert.equal(await amount.textContent(), "54328");
        }
      } catch (e) {
        failures.push([source, mode, e.message]);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(JSON.stringify(failures));
if (failures.length) process.exitCode = 1;
