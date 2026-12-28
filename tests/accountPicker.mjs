import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

async function seed(cardName = "远山") {
  const db = await new Promise((resolve) => {
    const r = indexedDB.open("WorthIt");
    r.onsuccess = () => resolve(r.result);
  });
  const tx = db.transaction(
    ["accounts", "pots", "potBalances", "fxCache"],
    "readwrite",
  );
  for (const [i, name, currency, balanceCents] of [
    [0, "星环", "GBP", 120000],
    [1, cardName, "CNY", 600000],
    [2, "晴川", "CNY", 10000],
  ]) {
    const id = "card" + i,
      potId = "pot" + i;
    tx.objectStore("accounts").add({
      id,
      name,
      type: "debit",
      last4: "031" + i,
      themeToken: "metal",
      order: i,
      archived: false,
      isDefault: i === 0,
    });
    tx.objectStore("pots").add({
      id: potId,
      accountId: id,
      isPrimary: true,
      order: 0,
      name: "主余额",
      interestMode: "none",
      defaultApyBps: 0,
    });
    tx.objectStore("potBalances").add({
      id: "slot" + i,
      potId,
      currency,
      balanceCents,
      updatedAt: 1,
    });
  }
  const date = new Date().toLocaleDateString("sv-SE");
  tx.objectStore("fxCache").put({
    currency: "GBP",
    baseCurrency: "CNY",
    date,
    checkedOn: date,
    rateToBase: "9.18",
  });
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
  db.close();
}
async function read() {
  const db = await new Promise((resolve) => {
    const r = indexedDB.open("WorthIt");
    r.onsuccess = () => resolve(r.result);
  });
  const tables = [
    "potBalances",
    "transfers",
    "adjustments",
    "items",
    "cashFlows",
  ];
  const tx = db.transaction(tables);
  const requests = tables.map((t) => tx.objectStore(t).getAll());
  await new Promise((resolve) => (tx.oncomplete = resolve));
  db.close();
  const [slots, transfers, adjustments, items, flows] = requests.map(
    (r) => r.result,
  );
  return {
    balances: slots.map((s) => s.balanceCents),
    transfers,
    adjustments,
    items,
    flows,
  };
}
// Only the Android inbox and vision output are synthetic. Parsing and selection run in the app.
function bridge() {
  if (!sessionStorage.scan) return;
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 800;
  let image = { id: "receipt", dataUrl: canvas.toDataURL() };
  localStorage.setItem(
    "worthit.vision.v1",
    JSON.stringify({
      baseUrl: "https://example.org/v1",
      model: "test",
      apiKey: "synthetic",
    }),
  );
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      "App",
      "OrderScreenshot",
      "VisionHttp",
      "Haptics",
      "WindowTheme",
      "AppUpdater",
      "CapacitorHttp",
    ].map((name) => ({
      name,
      methods: [
        "addListener",
        "removeListener",
        "peekScreenshot",
        "request",
        "acknowledgeScreenshot",
        "impact",
        "notification",
        "apply",
        "get",
        "getInstalledVersion",
      ].map((name) => ({
        name,
        rtype: name === "addListener" ? "callback" : "promise",
      })),
    })),
    nativeCallback() {
      return "1";
    },
    async nativePromise(_, method) {
      if (method === "peekScreenshot") return image;
      if (method === "acknowledgeScreenshot") image = {};
      if (method === "request")
        return {
          status: 200,
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    kind: "order",
                    items: [{ name: "合成耳机" }],
                    currency: "CNY",
                    paidAmount: "26",
                    channel: "京东",
                    paymentHint:
                      sessionStorage.scan === "储蓄卡尾号0312"
                        ? { type: "debit", last4: "0312" }
                        : null,
                  }),
                },
              },
            ],
          }),
        };
      return {};
    },
  };
}
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height, nickname] of [
    [390, 844, "未使用"],
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: width === 320 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) =>
      page
        .getByRole("button", { name, exact: typeof name === "string" })
        .last();
    const tap = (name) => button(name).click();
    async function checkDenied(scan, count, balances) {
      await page.evaluate((value) => (sessionStorage.scan = value), scan);
      await page.reload();
      await reveal(page);
      await tap("发送并识别");
      await button(/付款账户.*不关联.*未匹配/).waitFor();
      await tap("保存");
      await page.locator(".editorHeader").waitFor({ state: "detached" });
      await page.evaluate(() => delete sessionStorage.scan);
      await page.reload();
      await reveal(page);
      const after = await page.evaluate(read);
      const receipt = after.items.filter((item) => item.name === "合成耳机");
      assert.equal(receipt.length, count);
      for (const item of receipt) {
        assert.equal(item.purchasePrice, 2600);
        assert.equal(item.potBalanceId, undefined);
      }
      assert.deepEqual(after.balances, balances);
    }
    const twice = (name) =>
      button(name).evaluate((el) => {
        el.click();
        el.click();
      });
    const shot = async (name) => {
      if (process.env.SCREENSHOTS) {
        await page.waitForFunction(() =>
          [...document.querySelectorAll(".layer:not([inert])")].some(
            (el) =>
              getComputedStyle(el).opacity === "1" &&
              el.querySelector(".sheet")?.getBoundingClientRect().top <
                innerHeight,
          ),
        );
        await page.waitForTimeout(275);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + name + ".png",
        });
      }
    };
    try {
      await page.addInitScript(bridge);
      await page.goto(server.resolvedUrls.local[0]);
      await reveal(page);
      await page.evaluate(seed, nickname);
      if (nickname) {
        // Isolate the nickname case before any other transactions.
        await checkDenied("未使用银行卡尾号0312", 1, [120000, 600000, 10000]);
        assert.deepEqual(errors, []);
        console.log("390 cross-card nickname: unlinked, CNY 100 preserved");
        continue;
      }
      await page.reload();
      await reveal(page);
      for (let i = 1; i <= 2; i++) {
        await tap("极速记一笔");
        await tap("午餐");
        await tap("2");
        await tap("6");
        await tap(/付款账户/);
        await tap(/晴川/);
        await twice("记一笔");
        await page.locator(".quick").waitFor({ state: "detached" });
        const state = await page.evaluate(read);
        assert.equal(state.items.length, i);
        assert.equal(state.balances[2], 10000 - 2600 * i);
        assert(state.items.every((row) => row.potBalanceId === "slot2"));
      }
      await page.reload();
      await reveal(page);
      assert.equal((await page.evaluate(read)).balances[2], 4800);
      await tap("统计");
      await tap("总账视角");
      const daily = page.locator(".sunrise .display .sr-only").first();
      const before = await daily.textContent();
      assert.match(before, /\d/);
      await tap("净资产视角");
      await tap("账户互转");
      await page.getByLabel("实际转出", { exact: true }).fill("1000");
      await page
        .getByLabel("参考到账 · 待核对", { exact: true })
        .fill("9112.50");
      await tap(/显式手续费/);
      await page.getByLabel("手续费", { exact: true }).fill("2");
      await tap(/外扣/);
      await tap("返回");
      const summary = page.locator(".transfer [role=status]");
      assert.match(await summary.innerText(), /9.1125/);
      assert.match(await summary.innerText(), /85.86 CNY/);
      await tap("确认到账额");
      await button("记录互转").scrollIntoViewIfNeeded();
      await shot("dark-transfer");
      await twice("记录互转");
      await page.getByText(/互转已记录/).waitFor();
      const state = await page.evaluate(read);
      assert.deepEqual(state.balances, [19800, 1511250, 4800]);
      assert.equal(state.transfers.length, 1);
      assert.equal(state.flows[0].amountCents, 200);
      await tap("撤销");
      await page.getByText("已撤销", { exact: true }).waitFor();
      await tap("完成");
      assert.deepEqual(
        (await page.evaluate(read)).balances,
        [120000, 600000, 4800],
      );
      await tap("设置");
      await tap("浅色");
      await tap("统计");
      await tap("净资产视角");
      await tap("校准余额");
      await page.getByLabel(/银行实际余额/).fill("1180");
      await shot("light-calibration");
      await twice("确认校准");
      await page.getByText(/已校准 ·/).waitFor();
      await tap("完成");
      await tap("总账视角");
      assert.equal(await daily.textContent(), before);
      await page.reload();
      await reveal(page);
      const saved = await page.evaluate(read);
      assert.deepEqual(saved.balances, [118000, 600000, 4800]);
      assert.equal(saved.adjustments.length, 1);
      assert.equal(saved.adjustments[0].delta, -2000);
      assert(saved.transfers[0].reversedAt);
      assert.equal(saved.flows.length, 0);
      if (width === 390) {
        const denied = ["未能使用储蓄卡尾号0312", "未走银行卡尾号0312"];
        for (const [index, scan] of denied.entries()) {
          await checkDenied(scan, index + 1, saved.balances);
        }
      }
      await page.evaluate(() => (sessionStorage.scan = "储蓄卡尾号0312"));
      await page.reload();
      await reveal(page);
      await tap("发送并识别");
      const chip = button(/付款账户.*截图建议/);
      await chip.waitFor();
      assert.match(await chip.innerText(), /晴川/);
      await chip.scrollIntoViewIfNeeded();
      await shot("vision");
      await chip.click();
      await tap(/远山/);
      assert.match(await button(/付款账户/).innerText(), /远山/);
      if (width === 390) {
        await page.evaluate(() => delete sessionStorage.scan);
        await page.clock.install({ time: new Date("2026-12-28T04:00:00Z") });
        await page.reload();
        await reveal(page);
        await tap("账本");
        await page.locator(".payLink:visible").click();
        await page.getByLabel("税后到手", { exact: true }).fill("26");
        await tap(/工资收款账户/);
        await tap(/晴川/);
        await tap("保存工资方案");
        await tap(/核对到账/);
        await tap(/本期收款账户/);
        await tap(/远山/);
        await twice("确认实发入账");
        await page.getByText("工资已入账").waitFor();
        assert.deepEqual(
          (await page.evaluate(read)).balances,
          [118000, 602600, 4800],
        );
        await tap("返回");
        await tap("设置");
        await tap("周期扣费");
        await tap("记房租");
        await page.getByLabel("原币金额", { exact: true }).fill("12");
        await page.getByLabel("首扣日", { exact: true }).fill("2026-12-28");
        await tap(/付款账户/);
        await tap(/晴川/);
        await tap("保存计划");
        await tap(/本期付款账户/);
        await tap(/远山/);
        await twice("记这一期");
        await page.getByText("撤销入账", { exact: true }).waitFor();
        assert.deepEqual(
          (await page.evaluate(read)).balances,
          [118000, 601400, 4800],
        );
        console.log("salary + recurring passed");
      }
      assert.deepEqual(errors, []);
      console.log(
        width,
        height,
        "quick x2, transfer, reversal, adjustment, daily",
        before,
        "vision passed",
      );
    } catch (e) {
      console.log(
        width,
        errors,
        (await page.locator("body").innerText()).slice(-470),
      );
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
