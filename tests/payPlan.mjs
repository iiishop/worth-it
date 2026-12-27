import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    if (process.env.WIDTH && width !== Number(process.env.WIDTH)) continue;
    const page = await browser.newPage({
      viewport: { width, height },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 390 ? "no-preference" : "reduce",
    });
    page.setDefaultTimeout(4000);
    page.on("pageerror", (e) => console.error(e.message));
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const tap = async (...names) => {
      for (const name of names) await button(name).click();
    };
    const field = (name) => page.getByLabel(name, { exact: true });
    const shot = async (label) => {
      await page.waitForFunction(
        () => !document.querySelector(".layer")?.style.opacity,
      );
      assert(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll(".detail,.payPage,main")).every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
        ),
        label,
      );
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + label + ".png",
        });
    };
    await page.clock.setFixedTime(new Date("2026-04-08T02:00:00Z"));
    await page.goto(server.resolvedUrls.local[0]);
    if (width === 412) await tap("设置", "浅色", "物品");
    await tap("账本");
    await page.locator(".payLink:visible").click();
    await field("税后到手").fill("12345.67");
    await field("上班时间").fill("09:30");
    await field("下班时间").fill("18:30");
    await shot("work");
    await field("每周工作制").selectOption("custom");
    await tap("周六");
    await field("午休").uncheck();
    assert.equal(await field("午休开始").count(), 0);
    await field("午休").check();
    await tap("返回");
    await page.locator(".payLink:visible").click();
    assert.equal(await field("下班时间").inputValue(), "18:30");
    await tap("保存工资方案");
    await page.getByText("工资方案已保存").waitFor();
    await tap("调整工资", "按税前试算");
    await field("税前月薪").fill("20000");
    await field("每月绩效").fill("3500");
    await field("年终奖").fill("36000");
    const hero = page.locator(".payHero");
    const first = await hero.textContent();
    await field("绩效口径").selectOption("post_tax_net");
    assert.notEqual(await hero.textContent(), first);
    await field("绩效口径").selectOption("annual_bonus");
    await field("符合条件且今年未用过单计资格").check();
    await tap("下一步");
    const before = await hero.textContent();
    await field("缴费模板").selectOption("Shanghai");
    assert.notEqual(await hero.textContent(), before);
    await field("已核对历史参考与工资条").check();
    const social = await hero.textContent();
    await field("租房").fill("1500");
    assert.notEqual(await hero.textContent(), social);
    await field("房贷").fill("1000");
    await page.getByText(/不能同年/).waitFor();
    await field("房贷").fill("");
    await tap("下一步", "保存工资方案");
    await page.getByText("工资方案已保存").waitFor();
    await page.locator(".payChart").click({ position: { x: 80, y: 60 } });
    await page
      .locator(".payPage .paySection")
      .evaluate((el) => el.scrollIntoView());
    await shot("curve");
    await page.getByText("年终奖怎么计税", { exact: true }).click();
    await page.getByText(/单计全年税额/).waitFor();
    await page
      .getByText("年终奖怎么计税", { exact: true })
      .evaluate((e) =>
        e
          .closest(".paySection")
          .querySelector("h3")
          .scrollIntoView({ block: "center" }),
      );
    await shot("waterfall");
    await page.getByText("逐月明细", { exact: true }).click();
    await tap("隐藏薪资");
    const safe = async () => {
      assert.equal(
        await page.locator(".payChart,.payPage input,.payRail").count(),
        0,
      );
      assert.doesNotMatch(
        await page.locator("body").ariaSnapshot(),
        /¥|12345|20000|36000/,
      );
      assert.doesNotMatch(
        await page.locator("#root").innerHTML(),
        /¥|12345\.67|20000\.00|36000\.00/,
      );
    };
    await safe();
    await tap("返回", "统计");
    await safe();
    await shot("masked");
    await page.addInitScript(() => {
      window.leaked = false;
      new MutationObserver(() => {
        if (
          /¥|12345\.67|20000\.00/.test(
            document.getElementById("root")?.innerHTML,
          )
        )
          window.leaked = true;
      }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    });
    await page.reload();
    await button("显示薪资").waitFor();
    await safe();
    assert.equal(await page.evaluate(() => window.leaked), false);
    assert.match(await page.locator("main").innerText(), /09:30.*18:30/);
    await tap("显示薪资", "设置");
    await page.locator(".payLink:visible").click();
    await tap("调整工资", "时间与入账");
    assert.equal(await field("上班时间").inputValue(), "09:30");
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        value: true,
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await safe();
    await page.close();
    console.log(width, "salary, schedule, chart and privacy passed");
  }
  await concurrentEdits();
} finally {
  await browser.close();
  await server.close();
}

async function concurrentEdits() {
  const ctx = await browser.newContext({
    viewport: { width: 360, height: 780 },
    reducedMotion: "reduce",
  });
  ctx.setDefaultTimeout(6000);
  const open = async () => {
    const p = await ctx.newPage();
    await p.goto(server.resolvedUrls.local[0]);
    const click = (name) =>
      p.getByRole("button", { name, exact: true }).last().click();
    await click("设置");
    await p.locator(".payLink:visible").click();
    return {
      p,
      click,
      net: p.getByLabel("税后到手"),
      save: () =>
        p.getByRole("button", { name: "保存工资方案" }).evaluate((el) => {
          el.click();
          el.click();
        }),
    };
  };
  const a = await open(),
    b = await open();
  await a.net.fill("11111.11");
  await b.net.fill("22222.22");
  await a.p.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "profiles") {
        IDBObjectStore.prototype.put = original;
        throw new DOMException("test", "QuotaExceededError");
      }
      return original.apply(this, args);
    };
  });
  await a.save();
  await a.p.getByText(/没能保存/).waitFor();
  assert.equal(await a.net.inputValue(), "11111.11");
  await a.save();
  await a.p.getByText("工资方案已保存").waitFor();
  await b.save();
  await b.p.getByText(/方案已更改/).waitFor();
  await b.click("重新读取");
  await b.p.getByText("¥11111.11", { exact: true }).waitFor();
  const revision = await b.p.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => {
          const q = req.result
            .transaction("profiles")
            .objectStore("profiles")
            .getAll();
          q.onsuccess = () => resolve(q.result.map((p) => p.revision));
        };
      }),
  );
  assert.deepEqual(revision, [1]);
  await a.click("隐藏薪资");
  await b.p.getByText("薪资已隐藏", { exact: true }).waitFor();
  assert(!/11111|22222/.test(await b.p.locator("body").ariaSnapshot()));
  console.log(
    "quota failure, retry, double tap, two-window stale rejection, peer relock passed",
  );
  await ctx.close();
}
