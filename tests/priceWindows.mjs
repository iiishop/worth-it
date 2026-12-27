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
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await context.route(product, async (route) => {
    requests++;
    if (requests === 1) {
      await pending;
      return route.abort().catch(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({ status: 403, body: "登录后查看" });
  });
  try {
    await first.goto(url);
    await first.getByRole("button", { name: "记一物", exact: true }).waitFor();
    await first.evaluate(async (sourceUrl) => {
      const db = await new Promise((resolve) => {
        const request = indexedDB.open("WorthIt");
        request.onsuccess = () => resolve(request.result);
      });
      const tx = db.transaction("items", "readwrite");
      tx.objectStore("items").add({
        id: "shared",
        name: "合成耳机",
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
    await Promise.all([first.waitForRequest(product), open(first)]);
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
    await open(first);
    assert.equal(await price.textContent(), "¥250.00");
    assert.equal(requests, 3);
    console.log(
      "price cancellation, cross-page cooldown, explicit refresh and conflicting edit passed",
    );
  } finally {
    release();
    await context.close();
  }
}
