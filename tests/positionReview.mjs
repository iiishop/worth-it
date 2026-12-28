import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { installMarketBridge } from "./marketBridge.mjs";

export async function reviewShares(browser, url) {
  for (const [width, height, scale, path] of [
    [320, 480, 200, "cancel"],
    [390, 844, 200, "both"],
    [360, 780, 100, "partial"],
    [412, 915, 100, "single"],
  ]) {
    for (const light of [false, true]) {
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: true,
        isMobile: true,
        reducedMotion: light ? "reduce" : "no-preference",
      });
      page.setDefaultTimeout(5000);
      const click = (name) =>
        page.getByRole("button", { name, exact: true }).click();
      const form = page.locator(".fxBody");
      const boxes = form.getByRole("checkbox");
      const inputs = form.getByLabel("份额", { exact: true });
      const errors = form.getByRole("alert");
      const shot = async (stage) => {
        if (process.env.SCREENSHOTS)
          await page.screenshot({
            path:
              process.env.SCREENSHOTS +
              "/" +
              [width, light ? "light" : "dark", stage].join("-") +
              ".png",
          });
      };
      try {
        await installMarketBridge(page);
        await page.goto(url);
        await reveal(page);
        if (light) {
          await click("设置");
          await click("浅色");
        }
        await click("统计");
        await click("净资产视角");
        const png = await page.evaluate((scale) => {
          document.documentElement.style.fontSize = scale + "%";
          window.holdingLines = [
            "我的持仓",
            "600002合成甲持有100股",
            "600003 合成乙持有200股",
          ];
          return document.createElement("canvas").toDataURL().split(",")[1];
        }, scale);
        await click("截图离线识别");
        await form.locator("input[type=file]").setInputFiles({
          name: "mock2.png",
          mimeType: "image/png",
          buffer: Buffer.from(png, "base64"),
        });
        await boxes.nth(1).waitFor();
        const count = path === "single" ? 1 : 2;
        await boxes.first().check();
        if (count === 2) await boxes.last().check();
        await click("确认保存 " + count + " 项");
        await errors.first().waitFor();
        await shot("invalid");
        assert.equal(await errors.count(), count);
        assert.equal(
          await form
            .locator("label.row")
            .filter({ hasText: "待补份额" })
            .count(),
          2,
        );
        assert(
          await inputs.first().evaluate((input) => {
            const tip = document.getElementById(
              input.getAttribute("aria-describedby"),
            );
            const sheet = input.closest(".sheet").getBoundingClientRect();
            return (
              document.activeElement === input &&
              tip?.textContent.includes("请输入大于零的份额") &&
              [input, tip].every((el) => {
                const r = el.getBoundingClientRect();
                return (
                  r.top >= sheet.top &&
                  r.bottom <= Math.min(sheet.bottom, innerHeight) &&
                  r.left >= 0 &&
                  r.right <= innerWidth
                );
              })
            );
          }),
        );
        await inputs.first().fill("0");
        assert.equal(await errors.count(), count);
        await inputs.first().fill("100");
        assert.equal(await errors.count(), count - 1);
        if (path === "cancel") await boxes.last().uncheck();
        if (path === "partial") {
          await click("确认保存 " + count + " 项");
          await form.getByText(/已保存 1 项/).waitFor();
          assert.equal(await inputs.count(), 1);
          assert.equal(await errors.count(), 1);
        }
        if (path === "both" || path === "partial")
          await inputs.last().fill("200");
        assert.equal(await errors.count(), 0);
        if (path === "partial")
          assert(await form.getByText(/已保存 1 项/).isVisible());
        else assert.equal(await inputs.first().inputValue(), "100");
        await shot("fixed");
        await click("确认保存 " + (path === "both" ? 2 : 1) + " 项");
        await form.waitFor({ state: "detached" });
        await page.locator(".position").filter({ hasText: "600002" }).waitFor();
        assert.equal(
          await page.locator(".position").count(),
          path === "both" || path === "partial" ? 2 : 1,
        );
        console.log("review", width, light ? "light" : "dark", path, "pass");
      } finally {
        await page.close();
      }
    }
  }
}
