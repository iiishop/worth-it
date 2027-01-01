import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal, pickAcrossBackground } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  timezoneId: "America/Los_Angeles",
});
page.setDefaultTimeout(10000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const tap = async (...names) => {
  for (const name of names) await button(name).click();
};
const menu = async () => {
  await page.locator(".dock .add").tap();
  await page.getByRole("dialog", { name: "新增记录" }).waitFor();
};
const read = (store) =>
  page.evaluate(async (name) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const req = db.transaction(name).objectStore(name).getAll();
    const rows = await new Promise(
      (resolve) => (req.onsuccess = () => resolve(req.result)),
    );
    db.close();
    return rows;
  }, store);
const shot = async (name) => {
  if (!process.env.SCREENSHOTS) return;
  await page.waitForTimeout(550);
  await page.screenshot({
    path: process.env.SCREENSHOTS + "/" + name + ".png",
  });
};
const reload = async () => {
  await page.reload();
  await reveal(page);
};
try {
  const localDate = await page.evaluate(() =>
    new Date().toLocaleDateString("sv-SE"),
  );
  await page.goto(server.resolvedUrls.local[0]);
  await reveal(page);
  const editor = page.locator(".editorHeader");
  const paid = page.locator("input[name=paid]");
  const name = page.locator("input[name=name]");
  const open = async (entry) => {
    await menu();
    await tap(entry);
    await editor.waitFor();
  };
  await open("日常收支");
  await shot("daily");
  const title = await editor.locator("h2").innerText();
  await tap("关闭");
  await open("记好物");
  await shot("goods");
  assert.equal(title, "日常支出");
  assert.equal(await editor.locator("h2").innerText(), "记好物");
  const save = async (label) => {
    await button(label).evaluate((b) => {
      b.click();
      b.click();
    });
    await editor.waitFor({ state: "detached" });
  };
  const commit = page.locator(".editorFooter");
  assert.match(await commit.innerText(), /只记账/);
  await name.fill("合成耳机");
  const date = page.locator("input[name=date]");
  const earlier = new Date(localDate);
  earlier.setUTCDate(earlier.getUTCDate() - 3);
  await date.fill(earlier.toISOString().slice(0, 10));
  await paid.fill("369");
  const projection = page.locator(".goodsEstimate");
  assert.equal(await projection.count(), 1);
  assert.match(await projection.innerText(), /陪伴 3 天/);
  const daily = () => projection.locator(".money .sr-only").innerText();
  assert.match(await daily(), /123/);
  await paid.fill("360");
  assert.match(await daily(), /120/);
  await paid.fill("1360.25");
  await paid.evaluate((el) => el.setSelectionRange(3, 3));
  await paid.press("7");
  assert.equal(await paid.inputValue(), "13,760.25");
  assert.equal(await paid.evaluate((el) => el.selectionStart), 4);
  await paid.evaluate((el) => el.setSelectionRange(3, 3));
  await paid.press("Backspace");
  assert.equal(await paid.inputValue(), "1,760.25");
  await paid.fill("3");
  await paid.pressSequentially(",60");
  assert.equal(await paid.inputValue(), "3.60");
  await date.fill(localDate);
  await paid.fill("129");
  const chooser = page.waitForEvent("filechooser");
  await tap("封面操作");
  await (await chooser).setFiles([]);
  assert.equal(await paid.inputValue(), "129");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#564bd4";
    ctx.fillRect(0, 0, 300, 150);
    ctx.font = "80px sans-serif";
    ctx.fillStyle = "white";
    ctx.fillText("♫", 115, 100);
    return canvas.toDataURL().split(",")[1];
  });
  await pickAcrossBackground(page, page.getByLabel("从相册选图"), {
    name: "cover.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await page.locator(".preview img").waitFor();
  await shot("cover");
  await page.locator(".extra summary").click();
  await page.locator("input[name=current]").fill("1.234");
  await page.locator(".extra summary").click();
  await tap("保存");
  assert.equal(
    await page.locator("details.extra").evaluate((e) => e.open),
    true,
  );
  await page.locator("input[name=current]").fill("");
  await page.locator(".extra summary").click();
  await tap("关闭");
  await open("日常收支");
  assert.equal(await paid.inputValue(), "");
  await tap("午餐");
  await paid.fill("18");
  assert.equal(await name.inputValue(), "午餐");
  assert.ok((await commit.innerText()).includes("本地 " + localDate));
  assert.equal(
    await button("记一笔").locator(".money").getAttribute("aria-label"),
    "−¥18.00",
  );
  assert.equal(await page.getByRole("group", { name: "记账方向" }).count(), 0);
  const top = (locator) =>
    locator.evaluate((el) => el.getBoundingClientRect().top);
  assert((await top(paid)) < (await top(button("午餐"))));
  assert((await top(button("午餐"))) < (await top(name)));
  await shot("lunch");
  await tap("更换类型", "入账");
  await page.getByText(/保存流水将放弃/).waitFor();
  await shot("type");
  await tap("取消");
  assert.equal(await name.inputValue(), "午餐");
  assert.deepEqual(await read("cashFlows"), []);
  await tap("关闭");
  await open("记好物 继续填写");
  assert.equal(await paid.inputValue(), "129");
  await page.locator(".preview img").waitFor();
  await page.evaluate(() => {
    window.landed = 0;
    new MutationObserver(() => {
      const tracks = document.querySelectorAll(".goodsLanding > span");
      window.landed = Math.max(window.landed, tracks.length);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await save("保存");
  assert.equal(await page.evaluate(() => window.landed), 4);
  await page.locator(".goodsLanding").waitFor({ state: "detached" });
  await open("日常收支 继续填写");
  assert.equal(await paid.inputValue(), "18");
  await save("记一笔");
  await reload();
  const items = (await read("items")).sort(
    (a, b) => a.purchasePrice - b.purchasePrice,
  );
  assert.deepEqual(
    items.map((i) => [i.name, i.itemKind, i.purchasePrice]),
    [
      ["午餐", "instant", 1800],
      ["合成耳机", "durable", 12900],
    ],
  );
  assert.match(items[1].imageDataUrl, /^data:image\/jpeg/);
  await page.locator(".card").filter({ hasText: "合成耳机" }).first().waitFor();
  await tap("账本");
  // The LA purchase can belong to the preceding month in the Shanghai ledger.
  const ledgerMonth = await page.evaluate(() =>
    new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7),
  );
  if (localDate.slice(0, 7) !== ledgerMonth)
    await tap("选择月份", localDate.slice(0, 7));
  await page.locator(".entry").filter({ hasText: "午餐" }).first().waitFor();
  await shot("ledger");
  for (const [direction, action, amount] of [
    ["入账", "记入账", "30"],
    [/损益与/, "记非消费出账", "5"],
  ]) {
    await open("日常收支");
    await paid.fill(amount);
    await tap("更换类型");
    await page
      .getByRole("dialog", { name: "更换类型" })
      .getByRole("button", { name: direction, exact: true })
      .click();
    await tap("确认切换");
    assert.equal(await paid.inputValue(), amount);
    assert.equal(
      await button(action).locator(".money").getAttribute("aria-label"),
      action === "记入账" ? "+¥30.00" : "−¥5.00",
    );
    await shot(action === "记入账" ? "income" : "loss");
    await save(action);
  }
  await reload();
  assert.deepEqual(
    (await read("cashFlows"))
      .map((f) => [f.direction, f.category, f.amountCents])
      .sort(),
    [
      ["income", "salary", 3000],
      ["non_living_outflow", "investment_loss", 500],
    ],
  );
  assert.equal((await read("items")).length, 2);
  await open("记好物");
  await name.fill("合成选区测试");
  const select = (from, to = from) =>
    paid.evaluate(
      (el, [start, end]) => el.setSelectionRange(start, end),
      [from, to],
    );
  await paid.fill("1360.25");
  await select(1);
  await paid.press("Delete");
  assert.equal(await paid.inputValue(), "160.25");
  await paid.fill("1360.25");
  await select(0, 3); // 1,3
  await paid.press("Backspace");
  assert.equal(await paid.inputValue(), "60.25");
  await select(1, 4); // 0.2
  await paid.pressSequentially("7.8");
  assert.equal(await paid.inputValue(), "67.85");
  for (const key of ["Delete", "Control+x", "Backspace"]) {
    await paid.fill("1360.25");
    await paid.press("Home");
    await paid.press("ArrowRight");
    await paid.press("Shift+ArrowRight");
    assert.equal(
      await paid.evaluate((el) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      ),
      ",",
    );
    await paid.press(key);
    assert.equal(await paid.inputValue(), "1,360.25", key);
    assert.deepEqual(
      await paid.evaluate((el) => [el.selectionStart, el.selectionEnd]),
      [1, 1],
    );
    assert.equal(
      await button("保存").locator(".money").getAttribute("aria-label"),
      "−¥1,360.25",
    );
    if (key === "Backspace") continue; // Save directly after deleting the selection.
    await paid.press("9");
    assert.equal(await paid.inputValue(), "19,360.25");
    await paid.press("Backspace");
    assert.equal(await paid.inputValue(), "1,360.25");
  }
  await save("保存");
  await reload();
  assert.deepEqual(
    (await read("items"))
      .filter((i) => i.name === "合成选区测试")
      .map((i) => i.purchasePrice),
    [136025],
  );
  assert.deepEqual(errors, []);
  console.log(
    "Editor draft isolation, cover, lunch, cancel, signed flows and reload passed",
  );
} catch (error) {
  console.error((await page.locator("body").ariaSnapshot()).slice(-1000));
  throw error;
} finally {
  await browser.close();
  await server.close();
}
