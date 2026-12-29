import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

async function wallet({ seed, foreign }) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("WorthIt");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tables = ["accounts", "pots", "potBalances", "items", "cashFlows"];
  const tx = db.transaction(tables, seed ? "readwrite" : "readonly");
  const table = (key) => tx.objectStore(key);
  if (seed) {
    for (const [order, last4] of ["0311", "5072"].entries()) {
      table("accounts").add({
        id: last4,
        name: "远山",
        type: "debit",
        last4,
        themeToken: "metal",
        order,
        archived: false,
        isDefault: !order,
      });
      table("pots").add({
        id: last4,
        accountId: last4,
        isPrimary: true,
        order: 0,
        name: "主余额",
        interestMode: "none",
        defaultApyBps: 0,
      });
      table("potBalances").add({
        id: last4,
        potId: last4,
        currency: foreign && !order ? "GBP" : "CNY",
        balanceCents: order ? 10000 : 600000,
        updatedAt: 1,
      });
    }
  }
  const rows = tables.map((t) => table(t).getAll());
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  db.close();
  const [, , slots, items, flows] = rows.map((r) => r.result);
  return {
    balances: slots.map((s) => s.balanceCents),
    items: items
      .map((i) => [i.name, i.purchasePrice, i.potBalanceId ?? null])
      .sort(),
    flows: flows.map((f) => [f.category, f.amountCents, f.potBalanceId]).sort(),
  };
}

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const mode of ["local", "foreign", "empty"]) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(5000);
    const btn = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const tap = async (...names) => {
      for (const name of names) await btn(name).tap();
    };
    const read = () => page.evaluate(wallet, {});
    const reload = async () => {
      await page.reload();
      await reveal(page);
    };
    const card = page.locator(".quickCard");
    const check = async (balances, items, flows = []) =>
      assert.deepEqual(await read(), { balances, items, flows });
    const save = async (label = "记一笔") => {
      await btn(label).dblclick({ delay: 20 });
      await page.locator(".quick").waitFor({ state: "detached" });
    };
    const shot = async (name) => {
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(550);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + mode + "-" + name + ".png",
        });
      }
    };
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    const foreign = mode === "foreign",
      empty = mode === "empty";
    if (!empty) {
      await page.evaluate(wallet, { seed: true, foreign });
      await reload();
    }
    await tap("极速记一笔", "午餐", "1", "8");
    await shot("default");
    assert.equal(
      await btn("记一笔").locator(".money").getAttribute("aria-label"),
      "−¥18.00",
    );
    assert.match(await card.innerText(), empty || foreign ? /只记账/ : /0311/);
    const left = await card.boundingBox(),
      right = await btn("记一笔").boundingBox();
    assert(
      left.x + left.width <= right.x + 1 && Math.abs(left.y - right.y) < 1,
    );
    assert.match(await btn("记一笔").innerText(), /午餐/);
    await save();
    await reload();
    const initial = empty ? [] : foreign ? [600000, 10000] : [598200, 10000];
    const lunch = [["午餐", 1800, foreign || empty ? null : "0311"]];
    await check(initial, lunch);

    if (!empty) {
      if (!foreign) {
        await tap("极速记一笔", "午餐", "1", "8", /付款账户/, "不关联");
        assert.match(await card.innerText(), /只记账/);
        await tap("放弃草稿");
      }
      await tap("极速记一笔", "午餐", "2", "6", /付款账户/, "取消");
      assert.match(await card.innerText(), foreign ? /只记账/ : /0311/);
      await tap(/付款账户/, /5072/);
      if (!foreign) {
        await tap(/付款账户/, /0311/);
        assert.match(await card.innerText(), /0311/);
        await tap(/付款账户/, /5072/);
      }
      await tap("收起", "继续记一笔");
      assert.match(await card.innerText(), /5072/);
      await shot("switch");
      assert.equal(
        await btn("记一笔").locator(".money").getAttribute("aria-label"),
        "−¥26.00",
      );
      await check(initial, lunch);

      await save();
      const paid = [initial[0], 7400];
      const both = [...lunch, ["午餐", 2600, "5072"]];
      await check(paid, both);
      if (foreign) {
        await reload();
        await check(paid, both);
      } else {
        await tap("撤销");
        await page
          .locator(".toast")
          .filter({ hasText: "撤销" })
          .waitFor({ state: "detached" });
        await reload();
        await check(initial, lunch);

        await tap(
          "极速记一笔",
          "入账",
          "奖金",
          "5",
          /收款账户/,
          /5072/,
          /损益/,
        );
        assert.match(await card.innerText(), /0311/);
        await tap("入账");
        assert.match(await card.innerText(), /5072/);
        await save("记入账");
        await tap("极速记一笔", /损益/, "3", /付款账户/, /5072/);
        await save("记非消费出账");
        await reload();
        await check([598200, 10200], lunch, [
          ["bonus", 500, "5072"],
          ["investment_loss", 300, "5072"],
        ]);
      }
    }
    console.log(mode, await read());
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
