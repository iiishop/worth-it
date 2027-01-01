import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function resale(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 320, height: 680 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  const refund = page.locator('input[name="refund"]');
  const unknown = page.getByRole("checkbox", { name: /未记录回血价/ });
  const rate = page.locator('input[name="refundRate"]');
  async function open() {
    await page.reload();
    await reveal(page);
    const card = page.locator(".card");
    await card.waitFor();
    // WebView text zoom enlarges glyphs independently of rem-sized boxes.
    const zoom = await page.addStyleTag({
      content: ".cardSub { font-size: 26px; line-height: 36px }",
    });
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
        ),
    );
    const visible = await card.locator(".cardSub").evaluate((el) => {
      const sub = el.getBoundingClientRect();
      const line = el.querySelector("span").getBoundingClientRect();
      return (
        line.bottom <= sub.bottom + 1 &&
        line.top >= sub.top - 1 &&
        line.right <= sub.right + 1
      );
    });
    assert.ok(visible, "resale amount fits at 200% text zoom");
    await zoom.evaluate((el) => el.remove());
    await card.click();
    await click("编辑");
    await page.locator(".editorHeader").waitFor();
  }
  async function restore(currency, fxRateToBase, resaleFxRateToBase) {
    await page.goto(url);
    await reveal(page);
    await click("设置");
    await click("本地备份");
    const out = page.waitForEvent("download");
    await click("导出 JSON");
    const data = JSON.parse(await readFile(await (await out).path(), "utf8"));
    assert.equal(data.version, 9);
    const soldDate = "2026-01-11";
    data.items = [
      {
        id: "sample",
        name: "合成样本",
        categoryId: "other",
        ownerId: "self",
        tags: [],
        channel: "其他",
        isReceivedGift: false,
        createdAt: 1,
        updatedAt: 1,
        purchaseDate: "2026-01-01",
        itemKind: "durable",
        status: "sold",
        soldDate,
        currency,
        fxRateToBase,
        baseCurrency: "CNY",
        purchasePrice: 10000,
        resaleCurrency: "USD",
        resalePrice: 4001,
        resaleFxRateToBase,
      },
    ];
    data.cashFlows = [
      {
        id: "resale:sample",
        linkedItemId: "sample",
        currency: "USD",
        baseCurrency: "CNY",
        fxRateToBase: String(resaleFxRateToBase),
        direction: "income",
        category: "resale",
        amountCents: 4001,
        date: soldDate,
        ownerId: "self",
        tags: [],
      },
    ];
    await page.locator(".preferences input[type=file]").setInputFiles({
      name: "same.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
    await click("确认替换本机数据");
    await page.locator(".sheet").waitFor({ state: "detached" });
    await open();
    assert.equal(await refund.inputValue(), "40.01");
  }
  async function check(amount, lock) {
    const { row, flows } = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction(["items", "cashFlows"]);
      const get = (req) =>
        new Promise((resolve) => (req.onsuccess = () => resolve(req.result)));
      const [row, flows] = await Promise.all([
        get(tx.objectStore("items").get("sample")),
        get(tx.objectStore("cashFlows").getAll()),
      ]);
      db.close();
      return { row, flows };
    });
    assert.equal(row.resalePrice, amount);
    assert.equal(row.resaleCurrency, "USD");
    assert.equal(row.resaleFxRateToBase, lock);
    assert.deepEqual(
      flows.map((f) => [
        f.linkedItemId,
        f.currency,
        f.amountCents,
        f.fxRateToBase,
      ]),
      amount === undefined ? [] : [["sample", "USD", amount, String(lock)]],
    );
    console.log("sale", amount, lock, "flows", flows.length);
  }
  async function save(amount, lock) {
    await click("保存");
    await page.locator(".editorHeader").waitFor({ state: "detached" });
    await check(amount, lock);
  }
  try {
    await restore("USD", "8", 7);
    await refund.fill("11000000000000.00");
    await save(1100000000000000, 7);
    await open();
    await refund.fill("12000000000000.00");
    await save(1200000000000000, 7);
    await restore("USD", "7", 8);
    await refund.fill("12000000000000.00");
    await click("保存");
    await page.getByText("折算金额超出范围").waitFor();
    assert.equal(await refund.inputValue(), "12000000000000.00");
    await check(4001, 8);
    await refund.fill("11000000000000.00");
    await save(1100000000000000, 8);
    await restore("JPY", "0.048", 7.125);
    await refund.fill("45");
    await save(4500, 7.125);
    await open();
    await unknown.check();
    await save(undefined, undefined);
    await open();
    await page.evaluate(
      () => (document.documentElement.style.fontSize = "200%"),
    );
    await unknown.uncheck();
    await refund.fill("50");
    await click("保存");
    await page.getByText(/请填写有效的售出汇率/).waitFor();
    assert.equal(await refund.inputValue(), "50");
    await check(undefined, undefined);
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/resale-320.png",
      });
    await rate.fill("7.125");
    assert.equal(await refund.inputValue(), "50");
    await page.getByText(/请填写有效的售出汇率/).waitFor({ state: "detached" });
    await save(5000, 7.125);
    await open();
    assert.equal(await refund.inputValue(), "50.00");
    await check(5000, 7.125);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
