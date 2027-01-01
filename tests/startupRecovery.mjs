import assert from "node:assert/strict";

export async function checkStartupRecovery(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 412, height: 892 },
    timezoneId: "Asia/Shanghai",
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(url);
  await page.locator(".goods").waitFor();
  for (const name of ["极速记一笔", "午餐", "1", "8", "记一笔", "账本"])
    await button(name).last().tap();
  const lunch = page.locator(".journal .entry").filter({ hasText: "午餐" });
  assert.match(await lunch.innerText(), /¥18\.00/);

  // Interrupt only the first two opens. Count fresh schema reads so a
  // second error from reusing the broken connection cannot pass the test.
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    window.interruptions = 0;
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args);
      if (
        this.name === "WorthIt" &&
        tx.mode === "readonly" &&
        tx.objectStoreNames.length === this.objectStoreNames.length
      ) {
        tx.abort();
        if (++window.interruptions === 2)
          IDBDatabase.prototype.transaction = transaction;
      }
      return tx;
    };
    // Once opening succeeds, abort two initial snapshots after a real
    // request is issued. Dexie normally suppresses AbortError in liveQuery.
    let snapshotAborts = 0;
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      const request = getAll.apply(this, args);
      const tx = this.transaction;
      if (
        this.name === "cashFlows" &&
        tx.mode === "readonly" &&
        tx.objectStoreNames.contains("categories")
      ) {
        request.addEventListener("error", () => {
          if (request.error.name === "AbortError") window.interruptions++;
        });
        tx.abort();
        if (++snapshotAborts === 2) IDBObjectStore.prototype.getAll = getAll;
      }
      return request;
    };
  });
  await page.reload();
  let navigations = 0;
  page.on("framenavigated", () => navigations++);
  for (const count of [1, 2, 3, 4]) {
    await page.waitForFunction((n) => window.interruptions === n, count);
    await page.getByText("读取失败", { exact: true }).waitFor();
    assert.equal(await page.locator(".goods").count(), 0);
    await button("重新读取").tap();
  }
  await button("账本").tap();
  assert.match(await lunch.innerText(), /¥18\.00/);
  assert.equal(await page.locator(".journal .entry").count(), 1);
  assert.equal(await page.evaluate(() => window.interruptions), 4);
  assert.equal(navigations, 0);
  await page.close();
}
