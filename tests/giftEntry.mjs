import assert from "node:assert/strict";
import { reveal } from "./reveal.mjs";

async function snapshot() {
  const db = await new Promise((resolve) => {
    const req = indexedDB.open("WorthIt");
    req.onsuccess = () => resolve(req.result);
  });
  const names = ["items", "potBalances", "cashFlows"];
  const tx = db.transaction(names);
  const [items, slots, flows] = await Promise.all(
    names.map(
      (name) =>
        new Promise((resolve) => {
          const req = tx.objectStore(name).getAll();
          req.onsuccess = () => resolve(req.result);
        }),
    ),
  );
  db.close();
  return { items, balances: slots.map((b) => b.balanceCents), flows };
}

async function seedWallet() {
  const db = await new Promise((resolve) => {
    const req = indexedDB.open("WorthIt");
    req.onsuccess = () => resolve(req.result);
  });
  const tx = db.transaction(["accounts", "pots", "potBalances"], "readwrite");
  for (const [i, name] of ["日常卡", "备用卡"].entries()) {
    const id = "bank" + i,
      potId = "pot" + i;
    tx.objectStore("accounts").add({
      id,
      name,
      type: "debit",
      last4: i ? "5072" : "1836",
      themeToken: "metal",
      order: i,
      archived: false,
      isDefault: !i,
    });
    tx.objectStore("pots").add({
      id: potId,
      accountId: id,
      isPrimary: true,
      order: 0,
      name: "主余额",
      interestMode: "none",
      defaultApyBps: 0,
    });
    tx.objectStore("potBalances").add({
      id: "slot" + i,
      potId,
      currency: "CNY",
      balanceCents: 100000,
      updatedAt: 1,
    });
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
  db.close();
}

function cover() {
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 375;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 500, 375);
  gradient.addColorStop(0, "#abbef8");
  gradient.addColorStop(1, "#344979");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 600, 375);
  ctx.strokeStyle = "#202c52";
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.arc(300, 210, 129, Math.PI, 2 * Math.PI);
  ctx.stroke();
  for (const x of [142, 377]) {
    ctx.fillStyle = "#182844";
    ctx.beginPath();
    ctx.roundRect(x, 176, 81, 135, 30);
    ctx.fill();
    ctx.fillStyle = "#b8c8fc";
    ctx.beginPath();
    ctx.roundRect(x + 6, 180, 65, 116, 24);
    ctx.fill();
  }
  return canvas.toDataURL().split(",")[1];
}

export async function giftEntry(page, url) {
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const field = (name) =>
    page.locator(".layer:not([inert]) input[name=" + name + "]");
  const tap = (name) =>
    page.getByRole("button", { name, exact: true }).last().tap();
  const toggle = page.getByRole("switch", { name: "收到的礼物" });
  const shot = async (name) => {
    if (!process.env.SCREENSHOTS) return;
    await page.waitForTimeout(470);
    await page.screenshot({
      path: process.env.SCREENSHOTS + "/" + name + ".png",
    });
  };

  await page.goto(url);
  await reveal(page);
  await page.evaluate(seedWallet);
  await page.reload();
  await tap("记下第一件好物");
  await field("name").fill("城市头戴耳机");
  await field("paid").tap();
  assert.equal(await field("paid").getAttribute("inputmode"), "none");
  await field("paid").fill("399");
  await tap("清空");
  for (const key of "369") {
    await tap(key);
    assert.equal(
      await page.locator(".goodsNumber [aria-hidden] > span").innerText(),
      key,
    );
  }
  assert.equal(await field("paid").inputValue(), "369");
  await toggle.tap();
  await field("current").fill("2000");
  await field("from").fill("小橙");
  await field("occasion").fill("生日");
  const received = await page.evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() - 100);
    return date.toLocaleDateString("sv-SE");
  });
  await field("date").fill(received);
  await field("date").blur();
  await page.getByLabel("从相册选图").setInputFiles({
    name: "earphones.png",
    mimeType: "image/png",
    buffer: Buffer.from(await page.evaluate(cover), "base64"),
  });
  await page.locator(".preview img").waitFor();
  const done = page
    .locator(".goodsEntryTools")
    .getByRole("button", { name: "完成" });
  if (await done.isVisible()) await done.tap();
  await shot("gift");
  await page.waitForFunction(
    () =>
      document.querySelector(".preview").getBoundingClientRect().width > 300,
  );
  await field("name").tap();
  await page.waitForFunction(
    () =>
      document.querySelector(".preview").getBoundingClientRect().width < 100,
  );
  await done.tap();
  const footer = page.locator(".editorFooter");
  assert.match(await footer.innerText(), /收礼不扣款/);
  await toggle.tap();
  assert.match(await footer.innerText(), /日常卡/);
  assert.equal(
    await footer.locator(".money").getAttribute("aria-label"),
    "−¥369.00",
  );
  await toggle.tap();
  assert.equal(await field("current").inputValue(), "2000");
  assert.match(await page.locator(".goodsEstimate").innerText(), /陪伴 100 天/);
  await page.evaluate(() => {
    window.tracks = [];
    new MutationObserver(() => {
      const n = document.querySelectorAll(".goodsLanding > span").length;
      if (n) window.tracks.push(n);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await tap("保存");
  const card = page.locator(".card").filter({ hasText: "城市头戴耳机" });
  await card.waitFor();
  assert.ok(await page.evaluate(() => window.tracks.includes(4)));
  await shot("gift-card");
  assert.match(await card.innerText(), /陪伴 100 天/);
  assert.match(await card.innerText(), /¥2,000/);
  assert.doesNotMatch(await card.innerText(), /\/天/);
  await card.tap();
  await page.locator(".detail").waitFor();
  await page.waitForSelector(".detail[data-flight]");
  await page.keyboard.press("Escape");
  await page.locator(".detail").waitFor({ state: "detached" });
  await card.tap();
  await page.locator(".detail .gift").waitFor();
  await shot("gift-detail");
  assert.match(
    await page.locator(".detail .gift").innerText(),
    /小橙送的 · 生日/,
  );
  await tap("编辑");
  assert.equal(await field("occasion").inputValue(), "生日");
  await field("occasion").fill("纪念日");
  await tap("保存");
  await page.getByText("小橙送的 · 纪念日").waitFor();
  await page.reload();
  await card.waitFor();
  const first = await page.evaluate(snapshot);
  assert.equal(first.items.length, 1);
  const [gift] = first.items;
  assert.equal(gift.purchasePrice, 0);
  assert.equal(gift.currentPrice, 200000);
  assert.equal(gift.giftOccasion, "纪念日");
  assert.equal(gift.giftFrom, "小橙");
  assert.equal(gift.potBalanceId, undefined);
  assert.deepEqual(first.flows, []);
  assert.deepEqual(first.balances, [100000, 100000]);
  await tap("新增记录");
  await tap("记好物");
  await field("name").fill("自购耳机");
  await field("paid").fill("369");
  await footer.locator(".accountChip").tap();
  await page.getByRole("button", { name: /备用卡/ }).tap();
  assert.match(await footer.innerText(), /备用卡/);
  await toggle.tap();
  await toggle.tap();
  assert.match(await footer.innerText(), /备用卡/);
  // Abort the real IndexedDB transaction after payment, at the item write.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const req = put.apply(this, args);
      if (this.name === "items") {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return req;
    };
  });
  await tap("保存");
  await footer.getByRole("alert").waitFor();
  assert.deepEqual(await page.evaluate(snapshot), first);
  assert.equal(await field("paid").inputValue(), "369");
  await page.waitForFunction(
    () =>
      getComputedStyle(
        document.querySelector(".editorFooter").closest(".layer"),
      ).opacity === "1",
  );
  await shot("retry");
  await footer.locator(".primary").evaluate((b) => {
    b.click();
    b.click();
  });
  await page.locator(".card").filter({ hasText: "自购耳机" }).waitFor();
  await page.reload();
  await card.waitFor();
  const saved = await page.evaluate(snapshot);
  assert.equal(saved.items.length, 2);
  assert.deepEqual(saved.balances, [100000, 63100]);
  assert.equal(
    saved.items.find((i) => !i.isReceivedGift).potBalanceId,
    "slot1",
  );
  assert.deepEqual(saved.flows, []);
  // Simulate a pre-occasion gift with no sender or market estimate.
  await page.evaluate(async (id) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("items", "readwrite");
    const store = tx.objectStore("items");
    const req = store.get(id);
    req.onsuccess = () => {
      const {
        giftFrom,
        giftOccasion,
        currentPrice,
        currentPriceUpdatedAt,
        priceHistory,
        ...old
      } = req.result;
      store.put(old);
    };
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = reject;
    });
    db.close();
  }, gift.id);
  await page.reload();
  await card.tap();
  await page.locator(".detail .gift").waitFor();
  assert.match(await page.locator(".dailyPair").innerText(), /价值未填/);
  assert.equal(await page.locator(".detail .gift").innerText(), "收到的礼物");
  assert.deepEqual(errors, []);
  console.log("Gift, return, edit, wallet rollback, retry and reload passed");
  await page.close();
}
