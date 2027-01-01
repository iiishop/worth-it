import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Exercise the shipped settings importer offline, with no live quotes.
export async function recurringRecovery(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const load = async (snapshot) =>
    page.locator(".preferences input[type=file]").setInputFiles({
      name: "same.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(snapshot)),
    });
  const restore = async (snapshot) => {
    await load(snapshot);
    await button("确认替换本机数据").click();
    await page.locator(".sheet").waitFor({ state: "detached" });
  };
  const cost = async () => {
    await button("统计").click();
    await button("总账视角").click();
    return page.locator(".sunrise > .display");
  };
  await page.goto(url);
  await reveal(page);
  await button("设置").click();
  await button("本地备份").click();
  const dl = page.waitForEvent("download");
  await button("导出 JSON").click();
  const backup = JSON.parse(await readFile(await (await dl).path(), "utf8"));
  const date = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const rule = {
    id: "rent",
    ownerId: "self",
    name: "rent",
    firstDue: date,
    unit: "month",
    amountMinor: 31000,
    currency: "USD",
    shareBps: 10000,
    active: true,
    autoPost: true,
    skip: [],
  };
  const pay = { id: "jan", date, net: 10000, confirmed: true };
  const orphan = {
    id: "auto:" + JSON.stringify(["salary", pay.id]),
    direction: "income",
    category: "salary",
    ownerId: "self",
    date,
    tags: [],
    amountCents: pay.net,
    currency: "CNY",
    baseCurrency: "CNY",
    fxRateToBase: "1",
  };
  await load({
    ...backup,
    engine: { ...backup.engine, containsSalary: true, payRuns: [pay] },
    cashFlows: [orphan],
  });
  await page.getByText("无法恢复，本机数据未更改 · 重选文件").waitFor();
  assert.equal(await button("确认替换本机数据").count(), 0);
  await page.reload();
  await reveal(page);
  await button("设置").click();
  await button("本地备份").click();
  backup.fxCache = [];
  backup.engine.charges = [{ ...rule, unit: "days", step: 9999999 }];
  await load(backup);
  await page.getByText("无法恢复，本机数据未更改 · 重选文件").waitFor();
  assert.equal(await button("确认替换本机数据").count(), 0);
  backup.engine.charges = [rule];
  await restore(backup);
  await page.reload();
  await reveal(page);
  const pending = await cost();
  await pending.getByText("待核").waitFor();
  assert.equal(await pending.innerText(), "待核");
  await button("设置").click();
  await button("本地备份").click();
  backup.fxCache = [
    {
      currency: "USD",
      baseCurrency: "CNY",
      date,
      checkedOn: date,
      rateToBase: "7",
    },
  ];
  await load({
    ...backup,
    engine: {
      ...backup.engine,
      charges: [{ ...rule, amountMinor: 2_000_000_000_000_000 }],
    },
  });
  await page.getByText("无法恢复，本机数据未更改 · 重选文件").waitFor();
  assert.equal(await button("确认替换本机数据").count(), 0);
  await restore(backup);
  await reveal(page);
  const amount = await cost();
  const days = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0),
  ).getUTCDate();
  const expected = (Math.round(217000 / days) / 100).toFixed(2);
  await amount.getByText(expected, { exact: false }).first().waitFor();
  assert.ok((await amount.innerText()).includes(expected));
  // Simulate a rule accepted by a previous release. The library and the
  // restore action must remain available even on a cold start.
  await page.evaluate(
    async ({ rule, pay, orphan }) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(
        ["charges", "payRuns", "cashFlows"],
        "readwrite",
      );
      tx.objectStore("payRuns").add(pay);
      tx.objectStore("cashFlows").add(orphan);
      tx.objectStore("charges").add({
        ...rule,
        id: "overflow",
        amountMinor: 2_000_000_000_000_000,
      });
      tx.objectStore("charges").add({
        ...rule,
        id: "old",
        unit: "days",
        step: 9999999,
      });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    },
    { rule, pay, orphan },
  );
  await page.reload();
  await button("设置").click();
  await button("本地备份").click();
  await restore(backup);
  await page.reload();
  await (await cost()).getByText(expected, { exact: false }).first().waitFor();
  await page.close();
  console.log("offline recurring restore and FX recovery passed");
}
