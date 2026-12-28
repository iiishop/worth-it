import { reveal } from "./reveal.mjs";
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
    const options = {
      viewport: { width, height },
      locale: "zh-CN",
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 390 ? "no-preference" : "reduce",
    };
    // Fixed Playwright clocks carry performance.now() across reloads, while
    // the Web Animations timeline restarts. Measure transitions on real time.
    const motionPage = await browser.newPage(options);
    motionPage.setDefaultTimeout(4000);
    await motionPage.goto(server.resolvedUrls.local[0]);
    await exits(motionPage, width);
    await motionPage.close();
    const page = await browser.newPage(options);
    page.setDefaultTimeout(4000);
    page.on("pageerror", (e) => console.error(e.message));
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const tap = async (...names) => {
      for (const name of names) await button(name).click();
    };
    const field = (name) => page.getByLabel(name, { exact: true });
    const shot = async (label) => {
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll(".detail,.payStage>div")).every(
          (el) => getComputedStyle(el).opacity === "1",
        ),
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
    await page.getByText("金额已隐藏").waitFor();
    await reveal(page);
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
    await page.locator(".payPage").waitFor({ state: "detached" });
    assert(
      await page.evaluate(() =>
        document.activeElement.classList.contains("payLink"),
      ),
    );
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
    const breakdown = page.locator(".payPage .paySection").last();
    const post = await breakdown.innerText();
    for (const row of [
      /税前应发\s*¥20000.00/,
      /当月累计预扣\s*−¥1500.00/,
      /税后绩效\s*\+¥3500.00/,
      /实发到手\s*¥22000.00/,
    ])
      assert.match(post, row);
    await breakdown
      .getByText(/税后绩效/)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("post");
    await field("绩效口径").selectOption("annual_bonus");
    await field("符合条件且今年未用过单计资格").check();
    await tap("下一步");
    const before = await hero.textContent();
    await field("缴费模板").selectOption("Shanghai");
    assert.notEqual(await hero.textContent(), before);
    await field("已核对历史参考与工资条").check();
    const social = await hero.textContent();
    await tap("养老");
    await field("个人比例 %").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.activeElement?.dataset.field === "pension",
    );
    await field("租房").fill("1300");
    await field("租房").evaluate((el) =>
      el.scrollIntoView({ block: "center" }),
    );
    const scroll = () =>
      page.locator(".payPage").evaluate((el) => el.parentElement.scrollTop);
    await page.waitForFunction(
      () => document.querySelector(".payPage").parentElement.scrollTop > 100,
    );
    const y = await scroll();
    await tap("隐藏薪资");
    assert.equal(await page.locator(".payPage input").count(), 0);
    await tap("显示薪资");
    assert.equal(await field("租房").inputValue(), "1300");
    assert.equal(
      await page.evaluate(() => document.activeElement.dataset.field),
      "rent",
    );
    assert(
      Math.abs((await scroll()) - y) < 3,
      "restored scroll " + (await scroll()) + " vs " + y,
    );
    await shot("resume");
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
    const months = breakdown.locator("details").first().getByRole("button");
    assert.equal(await months.count(), 12);
    await months.nth(3).click();
    assert.equal(await months.nth(3).getAttribute("aria-current"), "true");
    await tap("调整工资");
    await field("税前月薪").fill("200000");
    for (const zoom of [100, 200]) await coordinates(page, width, zoom);
    await hero.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("large");
    assert.equal(await hero.textContent(), "¥135200.00");
    assert(
      await page.locator(".payHero,.payAxis span").evaluateAll(
        (els) =>
          els.length === 13 &&
          els.every((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length === 1;
          }),
      ),
    );
    const eye = page.locator(".payPage .payEye");
    assert((await eye.boundingBox()).x > width / 2);
    await tap("隐藏薪资");
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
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
  await nonSalaryPrivacy();
  await fundReview();
  await verifyAuthorization();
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
    await reveal(p);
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
async function nonSalaryPrivacy() {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const tap = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  await tap("新增记录");
  await tap("记好物");
  await page.locator('input[name="name"]').fill("合成耳机");
  await page.locator('input[name="paid"]').fill("5432.10");
  await tap("保存");
  await page.locator(".card").first().waitFor();
  await page.reload();
  await tap("账本");
  const locked = async () => {
    await page.getByText("金额已隐藏").waitFor();
    assert.doesNotMatch(await page.locator("body").ariaSnapshot(), /5,?432|¥/);
    assert.doesNotMatch(
      await page.locator("#root").innerHTML(),
      /5,?432\.10|¥/,
    );
  };
  await locked();
  await reveal(page);
  await page
    .locator(".balance .sr-only")
    .filter({ hasText: /5,432\.10/ })
    .waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await locked();
  await page.close();
  console.log("non-payroll cold start and background lock passed");
}

async function fundReview() {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-09-08T02:00:00Z"));
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  const click = async (...names) => {
    for (const name of names)
      await page.getByRole("button", { name, exact: true }).last().click();
  };
  const field = (name) => page.getByLabel(name, { exact: true });
  await click("设置");
  await page.locator(".payLink:visible").click();
  await click("按税前试算");
  await field("税前月薪").fill("40000");
  await click("下一步");
  await field("缴费模板").selectOption("Beijing");
  await click("住房公积金");
  await field("个人比例 %").fill("10");
  await field("单位比例 %").fill("10");
  await click("返回缴费明细", "下一步", "保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  await click("调整工资", "五险一金与扣除");
  assert.equal(await field("缴费模板").inputValue(), "Beijing");
  await click("住房公积金");
  await field("核定基数").fill("50000");
  const total = page
    .locator(".paySection summary")
    .filter({ hasText: "双边公积金" });
  assert.match(await total.innerText(), /7269\.60/);
  await click("返回缴费明细");
  await field("缴费模板").selectOption("custom");
  assert.match(await total.innerText(), /10000\.00/);
  await click("住房公积金");
  await field("个人实缴").fill("41000");
  await click("返回缴费明细", "下一步", "保存工资方案");
  await page.getByText("工资方案已保存").waitFor();
  assert.match(await page.locator(".paySection").innerText(), /负差待核/);
  assert.equal(await page.locator(".payHero").innerText(), "−¥1000.00");
  console.log("Beijing cap, manual reset and negative review passed");
  await page.close();
}

async function verifyAuthorization() {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  await page.clock.setFixedTime(new Date("2026-04-16T03:00:00Z"));
  await page.goto(server.resolvedUrls.local[0]);
  await click("显示薪资");
  await click("设置");
  await page.locator(".payLink:visible").click();
  await page.getByLabel("税后到手").fill("8100");
  const save = async () => {
    await click("保存工资方案");
    await page.getByText("工资方案已保存").waitFor();
  };
  await save();
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction("payRuns", "readwrite");
    tx.objectStore("payRuns").add({
      id: "due",
      date: "2026-04-15",
      net: 810000,
      confirmed: true,
    });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload();
  await click("显示薪资");
  await click("账本");
  assert.equal(await page.locator(".balance .sr-only").textContent(), "¥0.00");
  await page.locator(".payLink:visible").click();
  await click("调整工资");
  await page.getByLabel("发薪日自动记账").check();
  await save();
  await click("返回");
  await page.locator(".entry").waitFor();
  assert.equal(
    await page.locator(".balance .sr-only").textContent(),
    "¥8,100.00",
  );
  await page.reload();
  await click("显示薪资");
  await click("账本");
  await page.locator(".entry").waitFor();
  assert.equal(await page.locator(".entry").count(), 1);
  console.log(
    "UI off + confirmed due + restart: zero; enable + save: one; restart: one",
  );
  await page.close();
}

async function exits(page, width) {
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  await page.locator("main .payLink:visible").click();
  await button("显示薪资").click();
  await button("返回").click();
  await page.locator(".payPage").waitFor({ state: "detached" });
  assert(
    await page
      .locator("main .payEye:visible")
      .evaluate((el) => el === document.activeElement),
  );
  await button("隐藏薪资").click();
  for (const mode of ["locked", "relocked", "plain", "during"]) {
    if (mode === "plain") {
      await button("显示薪资").click();
      await button("账本").click();
    }
    await page.locator("main .payLink:visible").click();
    if (mode === "relocked") {
      await button("显示薪资").click();
      await button("隐藏薪资").click();
    }
    if (mode === "plain" || mode === "during") {
      await page.getByLabel("税后到手", { exact: true }).fill("5432.10");
    }
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector(".detail")).opacity === "1",
    );
    const frame = await button("返回").evaluate(
      (el, mode) =>
        new Promise((resolve) => {
          el.click();
          requestAnimationFrame(() => {
            const panel = document.querySelector(".payPage");
            const layer = panel?.closest(".layer");
            if (mode === "during") window.dispatchEvent(new Event("pagehide"));
            resolve({
              inert: layer?.inert,
              retained: !!panel?.isConnected,
              inputs: document.querySelectorAll(
                ".payPage input,.payChart,.payRail",
              ).length,
              hasAmount: document.body.innerHTML.includes("5432.10"),
            });
          });
        }),
      mode,
    );
    assert(
      frame.retained && frame.inert,
      JSON.stringify({ width, mode, frame }),
    );
    if (mode !== "plain") {
      assert.equal(frame.inputs, 0);
      assert(!frame.hasAmount);
    }
    await page.locator(".payPage").waitFor({ state: "detached" });
    assert(
      await page
        .locator("main .payLink:visible")
        .evaluate((el) => el === document.activeElement),
    );
    console.log(width, mode, frame);
  }
}

async function coordinates(page, width, zoom) {
  await page.evaluate(
    (z) => (document.documentElement.style.fontSize = z + "%"),
    zoom,
  );
  const metrics = await page
    .locator(".paySection:has(.payChart)")
    .evaluate((root) => {
      const controls = [...root.firstElementChild.children].map((el) => {
        const r = el.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2, r.width, r.height];
      });
      const positions = (el) => {
        const range = new Range(),
          walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const chars = [];
        while (walker.nextNode()) {
          const text = walker.currentNode;
          for (let i = 0; i < text.length; i++) {
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            const r = range.getBoundingClientRect();
            chars.push([text.data[i], Math.round(r.y), r.left, r.right]);
          }
        }
        return chars;
      };
      const delta = positions(root.querySelector("p"));
      return {
        controls,
        month: positions(root.firstElementChild.children[1]),
        delta: delta.slice(delta.findIndex((c) => c[0] === "−")),
        hero: positions(root.querySelector(".payHero")),
      };
    });
  const [left, month, right] = metrics.controls;
  assert(Math.abs(month[0] - width / 2) < 1);
  assert(left[0] < month[0] && right[0] > month[0]);
  for (const arrow of [left, right]) {
    assert(Math.abs(arrow[1] - month[1]) < 1);
    assert(arrow[2] >= 48 && arrow[3] >= 48);
  }
  assert.equal(metrics.delta.map((c) => c[0]).join(""), "−¥7140.00");
  for (const chars of [metrics.month, metrics.delta, metrics.hero]) {
    assert.equal(new Set(chars.map((c) => c[1])).size, 1);
    assert(chars.every((c) => c[2] >= 0 && c[3] <= width));
  }
  assert(
    metrics.month[0][2] >= left[0] + 24 &&
      metrics.month.at(-1)[3] <= right[0] - 24,
  );
  console.log(width, zoom, JSON.stringify(metrics));
}
