import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];
const out = process.env.SCREENSHOTS;
if (out) mkdirSync(out, { recursive: true });

const samplePhoto =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=";

async function data(page, ...tables) {
  return page.evaluate(async (names) => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("WorthIt");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction(names);
    const rows = await Promise.all(
      names.map(
        (name) =>
          new Promise((resolve) => {
            const req = tx.objectStore(name).getAll();
            req.onsuccess = () => resolve(req.result);
          }),
      ),
    );
    db.close();
    return rows;
  }, tables);
}

async function openCategories(page) {
  const btn = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" }).last();
  await btn("设置").tap();
  const add = btn("新增分类");
  if (!(await add.isVisible())) {
    const entry = page
      .getByRole("button", { name: /归属与分类|分类管理/ })
      .first();
    if (await entry.isVisible()) await entry.tap();
  }
  await add.waitFor();
}

async function createCategory(page, name) {
  const btn = (n) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" }).last();
  await btn("新增分类").tap();
  await page.getByLabel("分类名称", { exact: true }).last().fill(name);
  await btn("唱片").tap();
  await btn("浅紫").tap();
  await btn("保存分类").tap();
  await btn("删除" + name).waitFor();
  await page.waitForTimeout(300);
}

async function createPlan(page, { name, amount, firstDue, categoryId }) {
  const btn = (n) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" }).last();
  const field = (n) => page.getByLabel(n, { exact: true }).last();
  await btn("物品").tap();
  await btn("财务").tap();
  await btn("周期账单").tap();
  await btn("记会员").tap();
  await field("计划名称").fill(name);
  await field("原币金额").fill(amount);
  await field("首扣日").fill(firstDue);
  await page
    .locator(".chargeForm select")
    .filter({ hasText: "未分类" })
    .selectOption(categoryId);
  await btn("保存计划").tap();
  await page.locator(".chargeTicket").first().waitFor();
}

async function createPool(page, { name, categoryId, withActivity = false }) {
  const btn = (n) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" }).last();
  const field = (n) => page.getByLabel(n, { exact: true }).last();
  await btn("消耗").tap();
  await btn("新增记录").tap();
  await field("额度池名称").fill(name);
  await page.getByRole("combobox", { name: "分类" }).selectOption(categoryId);
  await btn("创建额度池").tap();
  await btn("记一笔充值").waitFor();
  if (withActivity) {
    await btn("记一笔充值").tap();
    await field("充值金额 · CNY").fill("100");
    await btn("保存充值").tap();
    await btn("校准当前余额").waitFor();
    await btn("校准当前余额").tap();
    await field("当前余额 · CNY").fill("68");
    await btn("保存盘点").tap();
    await btn("编辑").waitFor();
  }
}

async function createGoodsWithPhoto(page, { name, paid, categoryName }) {
  const btn = (n) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" }).last();
  await btn("新增记录").tap();
  await btn("记好物").tap();
  await page.locator("input[name=name]").last().fill(name);
  await page.locator("input[name=paid]").last().fill(paid);
  await btn(/^分类 /).tap();
  await btn(categoryName).tap();
  await btn("保存").tap();
  await page.locator(".goods").filter({ hasText: name }).waitFor();
  await page.waitForTimeout(350);
  await page.evaluate(
    async ({ itemName, photo }) => {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("WorthIt");
        r.onsuccess = () => resolve(r.result);
      });
      const tx = db.transaction("items", "readwrite");
      const store = tx.objectStore("items");
      const rows = await new Promise((resolve) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result);
      });
      const target = rows.find((row) => row.name === itemName);
      if (target) store.put({ ...target, imageDataUrl: photo });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = reject;
      });
      db.close();
    },
    { itemName: name, photo: samplePhoto },
  );
}

async function runCase(id) {
  const context = await browser.newContext({
    viewport: { width: 412, height: 892 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  const log = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  page.setDefaultTimeout(5500);

  const btn = (n) =>
    page.getByRole("button", { name: n, exact: typeof n === "string" }).last();
  const wait = (ms) => page.waitForTimeout(ms);
  const reload = async () => {
    await page.reload();
    await page.locator("main").waitFor();
  };
  const shot = async (tag) => {
    if (!out) return;
    if (tag === "warning") {
      await page.waitForFunction(() => {
        const layer = document.querySelector(".layer.bottom");
        const sheet = document.querySelector(".layer.bottom .sheet");
        if (!layer || !sheet) return false;
        const opacity = Number(getComputedStyle(layer).opacity);
        const y = new DOMMatrix(getComputedStyle(sheet).transform).m42;
        return opacity >= 0.99 && Math.abs(y) < 0.5;
      });
    } else {
      await wait(450);
    }
    await page.screenshot({ path: `${out}/${id}-${tag}.png` });
  };
  const customCategories = async () => {
    const [categories] = await data(page, "categories");
    return categories
      .filter((c) => !c.builtin)
      .sort((a, b) => a.order - b.order);
  };
  const snap = () =>
    data(page, "items", "charges", "pools", "cashFlows", "postings");

  try {
    await context.addInitScript((stamp) => {
      const NativeDate = Date;
      const shift = NativeDate.parse(stamp) - NativeDate.now();
      window.Date = class extends NativeDate {
        static now() {
          return NativeDate.now() + shift;
        }
        constructor(...args) {
          super(...(args.length ? args : [Date.now()]));
        }
      };
    }, "2026-12-29T10:00:00Z");
    await page.goto(url);
    await page.locator("main").waitFor();

    const name = "合成交通";
    const other = "合成出行";
    await openCategories(page);
    await createCategory(page, name);

    if (id === "CRUD") {
      await createCategory(page, other);
      const catNames = () => page.locator(".categoryName").allInnerTexts();
      const list = page
        .locator("ul")
        .filter({ has: page.locator(".grip") })
        .last();
      await list.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const drag = async (from, to, cancel) => {
        const box = async (label) =>
          page
            .locator("li")
            .filter({ hasText: label })
            .locator(".grip")
            .boundingBox();
        const a = await box(from);
        const z = await box(to);
        const cdp = await context.newCDPSession(page);
        const fire = (type, step) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints:
              step == null
                ? []
                : [
                    {
                      x: a.x + a.width / 2,
                      y: a.y + a.height / 2 + ((z.y - a.y) * step) / 12,
                    },
                  ],
          });
        await fire("touchStart", 0);
        for (let step = 1; step <= 12; step++) {
          await fire("touchMove", step);
          await wait(28);
        }
        await fire(cancel ? "touchCancel" : "touchEnd");
        await wait(650);
        await cdp.detach();
      };
      await drag(other, name, true);
      assert.deepEqual(await catNames(), [name, other]);
      await drag(other, name, false);
      assert.deepEqual(await catNames(), [other, name]);
      await reload();
      await openCategories(page);
      assert.deepEqual(await catNames(), [other, name]);
      await page.locator(".categoryName").filter({ hasText: other }).tap();
      const nameField = page.getByLabel("分类名称", { exact: true }).last();
      await nameField.fill(name);
      assert.equal(await btn("保存分类").isDisabled(), true);
      await nameField.fill("合成差旅");
      await btn("键盘").tap();
      await btn("海蓝").tap();
      await btn("保存分类").tap();
      await btn("删除合成差旅").waitFor();
      await reload();
      assert.deepEqual(
        (await customCategories()).map((c) => c.name),
        ["合成差旅", name],
      );
      log.push(["CRUD_OK", await customCategories()]);
    } else if (id === "Empty") {
      await btn("删除" + name).tap();
      await shot("warning");
      const dialog = page.getByRole("dialog");
      const prompt = await dialog.innerText();
      log.push(["prompt", prompt]);
      assert.match(prompt, /合成交通/);
      assert.match(prompt, /当前无关联/);
      assert.doesNotMatch(prompt, /0 件物品/);
      assert.equal(await dialog.locator("dl").count(), 0);
      await btn("取消").tap();
      await wait(300);
      assert.equal((await customCategories()).length, 1);
      await btn("删除" + name).tap();
      await btn("删除分类").tap();
      await page.getByText("分类已删除", { exact: true }).last().waitFor();
      await shot("result");
      await reload();
      assert.equal((await customCategories()).length, 0);
    } else if (id === "Plan" || id === "Pool" || id === "Both") {
      await createCategory(page, other);
      const [trafficCat, otherCat] = await customCategories();
      if (id === "Plan" || id === "Both") {
        await createPlan(page, {
          name: "合成月票",
          amount: "48",
          firstDue: "2027-01-08",
          categoryId: trafficCat.id,
        });
        if (id === "Plan") {
          await btn("新增").tap();
          await page
            .getByLabel("计划名称", { exact: true })
            .last()
            .fill("合成出行票");
          await page.getByLabel("原币金额", { exact: true }).last().fill("25");
          await page
            .getByLabel("首扣日", { exact: true })
            .last()
            .fill("2027-01-09");
          await page
            .locator(".chargeForm select")
            .filter({ hasText: "未分类" })
            .selectOption(otherCat.id);
          await btn("保存计划").tap();
          await page
            .getByText("合成出行票", { exact: false })
            .first()
            .waitFor();
        }
        await reload();
      } else {
        await reload();
      }

      if (id === "Pool" || id === "Both") {
        await createPool(page, {
          name: "合成公交",
          categoryId: trafficCat.id,
          withActivity: id === "Pool",
        });
        await reload();
      }

      if (id === "Both") {
        await createGoodsWithPhoto(page, {
          name: "合成耳机",
          paid: "128",
          categoryName: name,
        });
        await reload();
      }

      const before = await snap();
      log.push(["before", before]);
      await openCategories(page);
      await btn("删除" + name).tap();
      await shot("warning");
      const dialog = page.getByRole("dialog");
      const prompt = await dialog.innerText();
      log.push(["prompt", prompt]);

      assert.match(prompt, /合成交通/);
      assert.match(prompt, /其他/);
      assert.match(prompt, /不新增扣款/);
      assert.doesNotMatch(prompt, /0 件物品/);
      if (id === "Plan") {
        assert.match(prompt, /周期计划[\s\S]*1 个 · 合成月票/);
        assert.doesNotMatch(prompt, /储值池/);
      } else if (id === "Pool") {
        assert.match(prompt, /储值池[\s\S]*1 个 · 合成公交/);
        assert.doesNotMatch(prompt, /周期计划/);
      } else {
        assert.match(prompt, /物品[\s\S]*1 件 · 合成耳机/);
        assert.match(prompt, /周期计划[\s\S]*1 个 · 合成月票/);
        assert.match(prompt, /储值池[\s\S]*1 个 · 合成公交/);
      }

      await btn("取消").tap();
      await wait(300);
      assert.deepEqual(await snap(), before);

      await btn("删除" + name).tap();
      await wait(250);
      await btn("移入其他并删除").tap();
      await page.getByText("分类已删除", { exact: true }).last().waitFor();
      await shot("result");

      await reload();
      const after = await snap();
      const remaining = await customCategories();
      log.push(["after", after, remaining]);

      assert.deepEqual(
        remaining.map((c) => c.name),
        [other],
      );
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(
          after[i],
          before[i].map((row) =>
            row.categoryId === trafficCat.id
              ? { ...row, categoryId: "other" }
              : row,
          ),
        );
      }
      assert.deepEqual(after[3], before[3]);
      assert.deepEqual(after[4], before[4]);
    } else if (id === "Stale") {
      const [trafficCat] = await customCategories();
      await btn("删除" + name).tap();
      await btn("删除分类").waitFor();

      const peer = await context.newPage();
      peer.on("pageerror", (e) => errors.push(e.message));
      peer.setDefaultTimeout(5500);
      await peer.goto(url);
      await peer.locator("main").waitFor();
      await createPlan(peer, {
        name: "并发月票",
        amount: "36",
        firstDue: "2027-01-12",
        categoryId: trafficCat.id,
      });
      await peer.close();

      await btn("删除分类").tap();
      await page
        .getByText("分类或归属已变化，请重新确认", { exact: true })
        .last()
        .waitFor();
      await shot("stale");
      assert.equal((await customCategories()).length, 1);
      const [, chargesAfterStale] = await snap();
      assert.equal(chargesAfterStale[0].categoryId, trafficCat.id);

      await btn("删除" + name).tap();
      const dialog = page.getByRole("dialog");
      assert.match(await dialog.innerText(), /周期计划[\s\S]*1 个 · 并发月票/);
      await btn("移入其他并删除").tap();
      await page.getByText("分类已删除", { exact: true }).last().waitFor();
      await reload();
      assert.equal((await customCategories()).length, 0);
      const [, chargesAfterConfirm] = await snap();
      assert.equal(chargesAfterConfirm[0].categoryId, "other");
      log.push(["STALE_OK"]);
    } else if (id === "LightBoth") {
      await btn("浅色").tap();
      await wait(250);
      const [trafficCat] = await customCategories();
      await createPlan(page, {
        name: "合成月票",
        amount: "48",
        firstDue: "2027-01-08",
        categoryId: trafficCat.id,
      });
      await reload();
      await createPool(page, { name: "合成公交", categoryId: trafficCat.id });
      await reload();
      await openCategories(page);
      await btn("删除" + name).tap();
      await shot("warning");
      const prompt = await page.getByRole("dialog").innerText();
      assert.match(prompt, /周期计划[\s\S]*1 个 · 合成月票/);
      assert.match(prompt, /储值池[\s\S]*1 个 · 合成公交/);
      await btn("移入其他并删除").tap();
      await page.getByText("分类已删除", { exact: true }).last().waitFor();
      await reload();
      assert.equal((await customCategories()).length, 0);
      log.push(["LIGHT_OK"]);
    }

    assert.deepEqual(errors, []);
    console.log("categoryRemoval PASS", id);
  } finally {
    if (out) writeFileSync(`${out}/${id}.json`, JSON.stringify(log, null, 2));
    await context.close();
  }
}

try {
  const cases = (process.env.CASES || "CRUD,Empty,Plan,Pool,Both,Stale").split(
    ",",
  );
  for (const id of cases) await runCase(id);
} finally {
  await browser.close();
  await server.close();
}
