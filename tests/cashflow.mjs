import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [320, 480],
    [360, 780],
    [390, 844],
    [412, 915],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      reducedMotion: width === 360 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const click = async (...names) => {
      for (const name of names) await button(name).click();
    };
    const field = (name) =>
      page.locator('.sheet:not([inert]) input[name="' + name + '"]');
    const amounts = (selector) =>
      page.locator(selector + " .money .sr-only").allTextContents();
    async function shot(label) {
      await page.waitForTimeout(400);
      assert.deepEqual(
        await page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              ".sheet,.body,.flowTotals,.entry,.journal",
            ),
          ]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.className),
        ),
        [],
      );
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-" + label + ".png",
          fullPage: label !== "income" && !label.startsWith("loss"),
        });
    }
    async function checkCosts() {
      await click("好物");
      await page.locator(".card").first().waitFor();
      assert.deepEqual(
        await page.locator(".overview > .money .sr-only").allTextContents(),
        ["¥20.00"],
      );
      await click("统计", "总账视角");
      await page.locator(".sunrise .display").waitFor();
      assert.deepEqual(await amounts(".sunrise .display"), ["¥0.04"]);
      await click("物品", "账本");
    }
    async function balance(net, amount = "¥1,000.00") {
      await page.waitForFunction(
        (n) => document.querySelector(".balance .sr-only")?.textContent === n,
        net,
      );
      assert.deepEqual(await amounts(".flowTotals"), [net, amount, "¥20.00"]);
    }
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    await click("新增记录");
    await click("记好物");
    await field("name").fill("合成耳机");
    await field("paid").fill("20");
    await click("保存");
    await checkCosts();
    await click("好物", "新增记录");
    await click("记好物");
    await field("name").fill("未保存的物品");
    await page.locator(".extra summary").click();
    await field("current").fill("25");
    await click("更换类型", "入账", "确认切换");
    for (const name of ["name", "current", "url"])
      assert.equal(await field(name).count(), 0, name);
    await shot("income");
    await field("paid").fill("1000");
    await click("更换类型", "支出", "确认切换");
    assert.equal(await field("current").inputValue(), "25");
    await click("更换类型", "入账", "确认切换");
    assert.equal(await field("paid").inputValue(), "1000");
    await button("记入账").evaluate((el) => {
      el.click();
      el.click();
    });
    await click("账本");
    await balance("¥980.00");
    await click("极速记一笔");
    await page
      .getByRole("button", { name: /损益与/ })
      .last()
      .click();
    await click("投资收益 ↗");
    assert.equal(await button("投资收益").getAttribute("aria-pressed"), "true");
    await page
      .getByRole("button", { name: /损益与/ })
      .last()
      .click();
    await click("5", "0", "收起", "继续记一笔");
    await shot("loss");
    if (width === 320) {
      await button("记非消费出账").scrollIntoViewIfNeeded();
      await shot("loss-submit");
    }
    await click("记非消费出账");
    await balance("¥930.00");
    assert.deepEqual(await amounts(".deduction"), ["¥50.00"]);
    await click("撤销");
    await balance("¥980.00");
    await click("极速记一笔");
    await page
      .getByRole("button", { name: /损益与/ })
      .last()
      .click();
    await click("5", "0", "记非消费出账");
    await balance("¥930.00");
    await checkCosts();
    await balance("¥930.00");
    await click("入账");
    assert.equal(await page.locator(".entry").count(), 1);
    await page.locator(".entry").click();
    await page.getByText(/已锁定/).waitFor();
    await page.keyboard.press("Escape");
    await click("全部", "全部类型", "投资亏损");
    assert.equal(await page.locator(".entry").count(), 1);
    await balance("¥930.00");
    await click("清除筛选");
    await page.reload();
    await click("账本");
    await balance("¥930.00");
    assert.equal(await page.locator(".entry").count(), 3);
    await shot("ledger");
    await click("设置", "浅色", "物品", "账本");
    await shot("light");
    await page.evaluate(
      () => (document.documentElement.style.fontSize = "200%"),
    );
    await shot("large");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "cash flow passed");
  }
  await staleUndo();
} finally {
  await browser.close();
  await server.close();
}

async function staleUndo() {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const click = async (...names) => {
    for (const name of names)
      await page.getByRole("button", { name, exact: true }).last().click();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  await click("账本", "极速记一笔", "入账", "奖金", "0");
  assert(await page.getByRole("button", { name: "记入账" }).isDisabled());
  await click("退格", "8", "8");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "cashFlows") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("simulated failure", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  await click("记入账");
  await page.getByText(/未保存，内容已保留/).waitFor();
  await click("记入账");
  await page.locator(".entry").waitFor();
  assert.equal(await page.locator(".balance .sr-only").innerText(), "¥88.00");
  console.log(
    "zero rejected, simulated IndexedDB quota failure kept draft, retry saved once",
  );
  const peer = await page.context().newPage();
  await peer.goto(server.resolvedUrls.local[0]);
  // Raw IndexedDB bypasses Dexie notifications, exercising the transaction guard.
  async function update(change) {
    return peer.evaluate(async (change) => {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("WorthIt");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction("cashFlows", "readwrite");
      const table = tx.objectStore("cashFlows");
      const req = table.getAll();
      req.onsuccess = () => {
        if (change) table.put({ ...req.result[0], amountCents: 1000 });
      };
      return new Promise(
        (resolve) =>
          (tx.oncomplete = () => {
            db.close();
            resolve(req.result.map((f) => f.amountCents));
          }),
      );
    }, change);
  }
  assert.deepEqual(await update(true), [8800]);
  await page.bringToFront();
  await click("撤销");
  await page.getByText(/记录已更新/).waitFor();
  assert.deepEqual(await update(false), [1000]);
  console.log("stale undo rejected after second page changed amount");
  await page.reload();
  await click("账本");
  await page.locator(".entry").waitFor();
  assert.equal(await page.locator(".balance .sr-only").innerText(), "¥10.00");
  console.log("reloaded authoritative balance");

  await context.close();
}
