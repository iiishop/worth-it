import assert from "node:assert/strict";
import { background, reveal } from "./reveal.mjs";

export async function consumables(page) {
  page.setDefaultTimeout(5000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tap = (name) => button(name).click();
  const shot = async (name) => {
    if (process.env.BATCH_SHOTS) {
      await page.waitForTimeout(400);
      await page.screenshot({
        path: process.env.BATCH_SHOTS + "/" + name + ".png",
      });
    }
  };
  const status = async (value) => {
    await tap("筛选与排序");
    await page.getByLabel("状态筛选").selectOption(value);
    await tap("应用");
  };
  const read = () =>
    page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("WorthIt");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const tx = db.transaction(["items", "pools"]);
        return await Promise.all(
          ["items", "pools"].map(
            (store) =>
              new Promise((resolve, reject) => {
                const req = tx.objectStore(store).getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
              }),
          ),
        );
      } finally {
        db.close();
      }
    });
  await reveal(page);
  await tap("消耗");
  await shot("empty");
  assert.equal(await page.locator(".cycles").count(), 0);
  await tap("记消耗品");
  await page.getByRole("textbox", { name: "消耗品名称" }).fill("合成洗手液");
  await tap("关闭");
  await tap("记消耗品 · 续填");
  assert.equal(
    await page.getByRole("textbox", { name: "消耗品名称" }).inputValue(),
    "合成洗手液",
  );
  await page.getByRole("dialog").locator("input[name=paid]").fill("20");
  await tap("保存消耗品");
  await page.locator(".batchMain").waitFor();
  await button("记消耗品").waitFor();
  await shot("active");
  await tap("已用完");
  await button("再来一单").waitFor();
  await tap("撤销");
  await tap("已用完");
  await tap("再来一单");
  await button("已复购 · 查看下一批").waitFor();
  const [repeat] = await read();
  assert.deepEqual(
    repeat.map((r) => r.purchasePrice),
    [2000, 2000],
  );
  await tap("撤销");
  await tap("改价");
  await page.keyboard.press("Escape");
  await button("改价").waitFor();
  await status("active");
  await tap("搜索物品");
  await page.getByRole("searchbox").fill("无此商品");
  await tap("完成");
  await shot("filtered");
  assert.equal(await page.locator(".cycles").count(), 0);
  await tap("清除筛选");
  await tap("改价");
  const price = page.getByLabel("本次实付");
  const quantity = page.getByLabel("数量", { exact: true });
  const original = [await price.inputValue(), await quantity.inputValue()];
  await price.fill("99");
  await quantity.fill("9 瓶");
  await tap("取消");
  assert.equal((await read())[0].length, 1);
  await tap("改价");
  assert.deepEqual(
    [await price.inputValue(), await quantity.inputValue()],
    original,
  );
  await price.fill("32");
  await quantity.fill("2 瓶");
  await background(page);
  await shot("confirm");
  await button("确认复购").evaluate((el) => {
    el.click();
    el.click();
  });
  await button("已复购 · 查看下一批").waitFor();
  await page.reload();
  await reveal(page);
  await tap("消耗");
  await button("已复购 · 查看下一批").waitFor();
  const [rows, pools] = await read();
  assert.equal(pools.length, 0);
  assert.equal(rows.length, 2);
  const old = rows.find((r) => r.status === "finished");
  const next = rows.find((r) => r.status === "active");
  assert.equal(old.purchasePrice, 2000);
  assert.deepEqual(
    [next.reorderedFrom, next.purchasePrice, next.quantity],
    [old.id, 3200, "2 瓶"],
  );
  await shot("reloaded");
  await status("active");
  await page.locator(".batchMain").getByText(/2 瓶/).waitFor();
  assert.equal(await page.locator(".batchMain").count(), 1);
  await status("ended");
  const card = page.locator(".batchMain");
  await card.click();
  const detail = page.locator(".detail");
  await detail.getByText("已复购 · 查看下一批").click();
  await detail.getByText(/2 瓶/).waitFor();
  await shot("next");
  await tap("返回");
  await card.waitFor();
  assert.equal(await card.count(), 1);
  assert.equal(await card.getAttribute("data-item-id"), old.id);
  await tap("已复购 · 查看下一批");
  await detail.getByText(/2 瓶/).waitFor();
  await tap("返回");
  await shot("returned");
}
