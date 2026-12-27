import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
export async function visual(page, width, shot) {
  const find = (s) => page.locator(s);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const tap = (name) => button(name).tap();
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("items", "readwrite");
    tx.objectStore("items").clear();
    for (let i = 0; i < 8; i++)
      tx.objectStore("items").put({
        id: "asset" + i,
        name: "合成耳机" + i,
        channel: "京东",
        categoryId: "digital",
        status: "active",
        itemKind: "durable",
        isReceivedGift: false,
        ownerId: "self",
        tags: [],
        currency: "CNY",
        baseCurrency: "CNY",
        fxRateToBase: "1",
        purchasePrice: i === 2 ? 0 : 10000,
        currentPrice: i === 1 ? 0 : 8000,
        purchaseDate: "2025-01-01",
        createdAt: i + 1,
        updatedAt: i + 1,
      });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload();
  await reveal(page);
  const card = (i) => find('[data-item-id="asset' + i + '"]');
  await card(0).waitFor();
  for (const [i, text] of [
    [0, "保值 80%"],
    [1, "保值 0%"],
    [2, "保值 —"],
  ]) {
    await card(i).tap();
    assert.ok((await find(".detail .value").innerText()).includes(text));
    await tap("返回");
    await find(".detail").waitFor({ state: "hidden" });
  }
  await card(0).tap();
  await tap("更新现价");
  await page.getByLabel("现价 · 清空可移除").fill("120");
  await tap("保存现价");
  await find(".gainNotice").waitFor();
  assert.equal(
    await find(".gainNotice .burst i").count(),
    width === 412 ? 0 : 12,
  );
  if (width === 390) {
    await tap("编辑");
    await tap("关闭");
    await find(".sheet").waitFor({ state: "hidden" });
    assert.equal(await find(".gainNotice").count(), 0);
  }
  await tap("返回");
  await find(".detail").waitFor({ state: "hidden" });
  assert.equal(await find(".burst").count(), 0);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    scrollTo(0, 0);
  });
  await tap("筛选与排序");
  await tap("陪伴最久");
  await tap("应用");
  await tap("筛选与排序");
  await button("陪伴最久").scrollIntoViewIfNeeded();
  await shot("sort200");
  assert(
    await button("陪伴最久").evaluate((b) => {
      const box = b.getBoundingClientRect(),
        p = b.parentElement.getBoundingClientRect();
      return (
        box.left >= p.left + 3.9 &&
        box.right <= p.right - 3.9 &&
        box.bottom <= innerHeight &&
        b.scrollWidth <= b.clientWidth + 1
      );
    }),
  );
  await tap("应用");
  await find(".card").last().tap();
  await tap("更多");
  await tap("删除");
  await button("撤销").waitFor();
  await shot("undo200");
  assert(
    await button("撤销").evaluate((b) => {
      const r = b.getBoundingClientRect(),
        dock = document.querySelector(".dock").getBoundingClientRect();
      return (
        scrollY > 0 &&
        b.closest(".receipts").getBoundingClientRect().top >= 0 &&
        r.bottom <= dock.top - 12 &&
        b.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        )
      );
    }),
  );
  await tap("撤销");
  await page.waitForFunction(
    () => document.querySelectorAll(".card").length === 8,
  );
  console.log(width, "badge, gain, sort and undo passed");
}
