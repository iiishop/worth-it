import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

async function seed({ fx, single }) {
  const db = await new Promise((resolve) => {
    const r = indexedDB.open("WorthIt");
    r.onsuccess = () => resolve(r.result);
  });
  const tx = db.transaction(
    ["accounts", "pots", "potBalances", "fxCache"],
    "readwrite",
  );
  for (const [i, name, currency, balanceCents] of [
    [0, "星环", fx ? "GBP" : "CNY", single ? 50000 : 120000],
    [1, "星环", "CNY", 50000],
  ]) {
    if (single && i) continue;
    const id = "card" + i,
      potId = "pot" + i;
    tx.objectStore("accounts").add({
      id,
      name,
      type: "debit",
      last4: single ? "0311" : i ? "6218" : "5072",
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
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const mode of ["single", "same", "fx"]) {
    const single = mode === "single",
      fx = mode === "fx";
    const page = await browser.newPage({
      viewport: { width: 412, height: 892 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(7500);
    const btn = (name) =>
      page
        .getByRole("button", { name, exact: typeof name === "string" })
        .last();
    const tap = (name) => btn(name).click();
    const shot = async (name) => {
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(500);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + name + ".png",
        });
      }
    };
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    await page.evaluate(seed, { fx, single });
    const open = async () => {
      await page.reload();
      await reveal(page);
      await tap("账本");
      await tap("卡包");
      await page
        .locator(".wi-face")
        .filter({ hasText: single ? "0311" : "5072" })
        .click({ position: { x: 55, y: 20 } });
      await btn("＋口袋").waitFor();
    };
    await open();
    if (single) {
      await btn(/添加口袋后互转/).waitFor();
      await tap("校准余额");
      await page.getByLabel(/银行实际余额/).fill("480");
      await shot("cancel");
      await tap("取消");
      assert.deepEqual((await page.evaluate(read)).balances, [50000]);
      await tap("校准余额");
      await page.getByLabel(/银行实际余额/).fill("510");
      await tap("确认校准");
      await btn("撤销").waitFor();
      assert.deepEqual((await page.evaluate(read)).balances, [51000]);
      await tap("撤销");
      await page.getByText("已撤销").waitFor();
      await tap("完成");
      await tap("＋口袋");
      await page.getByLabel("口袋名称").fill("日常");
      await page.getByLabel("初始余额").fill("80");
      await tap("保存");
      await page.locator(".wi-pocket", { hasText: "日常" }).waitFor();
      await tap("管理口袋");
      await page.getByLabel("设为主口袋").check();
      await tap("保存");
      await page.locator(".wi-source", { hasText: "日常" }).waitFor();
      await tap("＋添加币种");
      await page.locator("select").last().selectOption({ label: "USD" });
      await page.getByLabel("初始余额").fill("30");
      await tap("保存");
      await btn(/日常.*2 币种/).waitFor();
      await open();
      await btn(/日常.*主口袋.*2 币种/).waitFor();
      await shot("primary");
      await tap("账户互转");
      await tap(/转出账户.*日常.*CNY/);
      await tap(/日常.*USD/);
      await btn(/转出账户.*日常.*USD/).waitFor();
      await shot("switched");
      await tap("对调账户");
      await btn(/转入账户.*日常.*USD/).waitFor();
      await tap("取消");
      await tap("校准余额");
      await btn(/校准账户.*日常.*CNY/).waitFor();
      await tap("取消");
      await page.reload();
      await reveal(page);
      await tap("极速记一笔");
      for (const name of ["午餐", "1", "8", "记一笔"]) await tap(name);
      await page.locator(".quick").waitFor({ state: "detached" });
      await open();
      const state = await page.evaluate(read);
      assert.deepEqual(
        state.balances.sort((a, b) => a - b),
        [3000, 6200, 50000],
      );
      assert.equal(state.transfers.length, 0);
      assert.equal(state.adjustments.length, 1);
      await tap(/日常.*2 币种/);
      await shot("paid");
      console.log(
        "PASS single calibration, cancel, undo, primary and payment",
        state.balances,
      );
      await page.close();
      continue;
    }
    await shot(fx ? "fx-card" : "card");
    await tap("账户互转");
    await btn(/转出账户.*5072/).waitFor();
    await btn(/转入账户.*6218/).waitFor();
    const amount = page.getByLabel("实际转出", { exact: true });
    await amount.fill("1201");
    await page.getByText(/余额不足/).waitFor();
    await amount.fill(fx ? "1000" : "150");
    if (fx) {
      await page.getByLabel(/参考到账/).fill("9112");
      await tap("恢复参考");
      await tap("恢复手填");
      assert.equal(
        await page.getByLabel("实际到账", { exact: true }).inputValue(),
        "9112",
      );
      await tap("恢复参考");
      await tap(/显式手续费/);
      await page.getByLabel("手续费", { exact: true }).fill("2");
      await tap("返回");
      assert.equal(
        (await page.getByLabel(/参考到账/).inputValue()).replaceAll(",", ""),
        "9161.64",
      );
    }
    await shot(fx ? "fee" : "preview");
    await tap("确认到账额");
    await btn("记录互转").evaluate((el) => {
      el.click();
      el.click();
    });
    await btn("撤销").waitFor();
    const result = await page.locator(".transfer").innerText();
    assert.match(result, /5072.*[\s\S]*6218/);
    await shot(fx ? "fx-result" : "result");
    const after = await page.evaluate(read);
    assert.equal(after.transfers.length, 1);
    assert.deepEqual(after.balances, fx ? [20000, 966164] : [105000, 65000]);
    if (fx) {
      assert.equal(after.flows.length, 1);
      await tap("撤销");
      await page.getByText("已撤销").waitFor();
      assert.equal((await page.evaluate(read)).flows.length, 0);
      await shot("undo");
    }
    await tap("完成");
    await btn("＋口袋").waitFor();
    await open();
    assert.deepEqual(
      (await page.evaluate(read)).balances,
      fx ? [120000, 50000] : [105000, 65000],
    );
    console.log("PASS", result);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
