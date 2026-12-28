import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";

export async function priceWindows(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  context.setDefaultTimeout(5000);
  const pages = await Promise.all([context.newPage(), context.newPage()]);
  const [first, second] = pages;
  const click = (page, name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  const open = (page) => page.locator(".card").click();
  const back = async (page) => {
    await click(page, "返回");
    await page.locator(".detail").waitFor({ state: "detached" });
  };
  const blocked = (page) => page.getByText(/暂时取不到现价/).waitFor();
  const product = "https://item.jd.com/synthetic";
  let requests = 0;
  let release, releaseQuote;
  const quote = new Promise((resolve) => {
    releaseQuote = resolve;
  });
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await context.route(product, async (route) => {
    requests++;
    if (requests === 1) {
      await pending;
      return route.abort().catch(() => {});
    }
    if (requests > 3) {
      await quote;
      return route.fulfill({
        contentType: "text/html",
        body: '<script type="application/ld+json">{"@type":"Product","offers":{"priceCurrency":"CNY","price":199}}</script>',
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({ status: 403, body: "登录后查看" });
  });
  try {
    await first.goto(url);
    await reveal(first);
    await first
      .getByRole("button", { name: "新增记录", exact: true })
      .waitFor();
    await first.evaluate(async (sourceUrl) => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("WorthIt");
        request.onsuccess = () => resolve(request.result);
      });
      const tx = db.transaction("items", "readwrite");
      tx.objectStore("items").add({
        id: "shared",
        name: "合成耳机",
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
        purchasePrice: 32000,
        purchaseDate: "2025-01-01",
        ownerId: "self",
        tags: [],
        categoryId: "digital",
        channel: "京东",
        status: "active",
        createdAt: 1,
        updatedAt: 1,
        sourceUrl,
        lastPriceAutoCheckAt: "2025-01-01T00:00:00Z",
      });
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
    }, product);
    await Promise.all(pages.map((page) => page.goto(url)));
    await Promise.all(pages.map(reveal));
    await first.emulateMedia({ reducedMotion: "no-preference" });
    await open(first);
    await first
      .locator(".detail header button")
      .first()
      .evaluate((el) => el.click());
    await first.locator(".detail").waitFor({ state: "detached" });
    assert.equal(
      requests,
      0,
      "closing during entry must not start an automatic GET",
    );
    await first.emulateMedia({ reducedMotion: "reduce" });
    await Promise.all([first.waitForRequest(product), open(first)]);
    const lockName = "worth-it:auto-price:shared";
    const queued = (page) =>
      page.waitForFunction(
        async (name) =>
          (await navigator.locks.query()).pending.some(
            (lock) => lock.name === name,
          ),
        lockName,
      );
    await back(first);
    release();
    await Promise.all(pages.map(open));
    await Promise.race(pages.map(blocked));
    assert.equal(requests, 2, "one cancelled GET and one shared automatic GET");
    await Promise.all(pages.map(back));
    await Promise.all(pages.map(open));
    await click(second, "刷新现价");
    await blocked(second);
    assert.equal(requests, 3, "only explicit refresh bypasses cooldown");
    for (const page of pages) {
      await click(page, "手动改价");
      await page
        .getByLabel("现价 · 清空可移除")
        .fill(page === first ? "256" : "250");
    }
    await click(second, "保存现价");
    const price = first.locator(".valuePanel dd .sr-only");
    await price.filter({ hasText: "250.00" }).waitFor({ state: "attached" });
    await click(first, "保存现价");
    await first.getByRole("alert").filter({ hasText: "记录已改变" }).waitFor();
    await first.reload();
    await reveal(first);
    await open(first);
    assert.equal(await price.textContent(), "¥250.00");
    assert.equal(requests, 3);
    // An old request and its waiter must both yield to a third page's edit.
    const readRow = async (expire = false) =>
      first.evaluate(async (expire) => {
        const db = await new Promise((resolve) => {
          const request = indexedDB.open("WorthIt");
          request.onsuccess = () => resolve(request.result);
        });
        const tx = db.transaction("items", expire ? "readwrite" : "readonly");
        const store = tx.objectStore("items");
        const request = store.get("shared");
        if (expire)
          request.onsuccess = () =>
            store.put({
              ...request.result,
              lastPriceAutoCheckAt: "2025-01-01T00:00:00Z",
            });
        await new Promise((resolve) => (tx.oncomplete = resolve));
        db.close();
        return request.result;
      }, expire);
    await Promise.all(pages.map(back));
    await readRow(true);
    await Promise.all(pages.map((page) => page.reload()));
    await Promise.all(pages.map(reveal));
    const editor = await context.newPage();
    await editor.goto(url);
    await reveal(editor);
    await Promise.all([first.waitForRequest(product), open(first)]);
    await open(second);
    await queued(second);
    await open(editor);
    await click(editor, "手动改价");
    await editor.getByLabel("现价 · 清空可移除").fill("275");
    await click(editor, "保存现价");
    await price.filter({ hasText: "275.00" }).waitFor({ state: "attached" });
    const saved = await readRow();
    assert.equal(saved.currentPrice, 27500);
    assert.equal(saved.priceHistory.at(-1).source, "manual");
    releaseQuote();
    await first.evaluate(
      (name) => navigator.locks.request(name, () => {}),
      lockName,
    );
    await first.reload();
    await reveal(first);
    assert.deepEqual(await readRow(), saved);
    assert.equal(requests, 4, "no GET for a stale waiter");
    // With no intervening edit, cancelling the first page frees the lock
    // for an already queued second page.
    await readRow(true);
    await Promise.all(pages.map((page) => page.reload()));
    await Promise.all(pages.map(reveal));
    let finish;
    const delayed = new Promise((resolve) => {
      finish = resolve;
    });
    await first.route(product, async (route) => {
      await delayed;
      await route.abort().catch(() => {});
    });
    try {
      await Promise.all([first.waitForRequest(product), open(first)]);
      await open(second);
      await queued(second);
      await back(first);
    } finally {
      finish();
    }
    await second
      .locator(".valuePanel dd .sr-only")
      .filter({ hasText: "199.00" })
      .waitFor({ state: "attached" });
    assert.equal(requests, 5, "one waiter takes over when the holder cancels");
    assert.equal((await readRow()).currentPrice, 19900);
    await open(first);
    await click(first, "已退役");
    // Withhold the library read completion until this page is closed.
    // Writes and the other tab's liveQuery still run normally.
    await second.evaluate(() => {
      const proto = IDBTransaction.prototype;
      const complete = Object.getOwnPropertyDescriptor(proto, "oncomplete");
      Object.defineProperty(proto, "oncomplete", {
        ...complete,
        set(listener) {
          if (
            this.mode === "readonly" &&
            this.objectStoreNames.contains("items") &&
            this.objectStoreNames.contains("cashFlows")
          )
            return;
          complete.set.call(this, listener);
        },
      });
    });
    await click(second, "手动改价");
    await second.getByLabel("现价 · 清空可移除").fill("275");
    await click(second, "保存现价");
    await price.filter({ hasText: "275.00" }).waitFor({ state: "attached" });
    assert.equal(
      await second.locator(".valuePanel dd .sr-only").textContent(),
      "¥275.00",
    );
    await click(first, "确认退役");
    await first.getByRole("alert").filter({ hasText: "记录已改变" }).waitFor();

    await click(second, "刷新现价");
    await second.getByRole("button", { name: "采用现价" }).waitFor();
    await click(second, "采用现价");
    await second.getByText("现价已更新").waitFor();
    assert.equal(
      await second.locator(".valuePanel dd .sr-only").textContent(),
      "¥199.00",
    );
    await click(second, "已退役");
    await click(second, "确认退役");
    await second.getByText("结算已更新").waitFor();
    assert.equal(
      await second.getByRole("button", { name: "恢复服役中" }).count(),
      1,
    );
    assert.equal((await readRow()).status, "retired");
    console.log(
      "price cancellation, cross-page cooldown, explicit refresh, stale waiter and cancellation handoff passed",
    );
  } finally {
    release();
    releaseQuote();
    await context.close();
  }
}
