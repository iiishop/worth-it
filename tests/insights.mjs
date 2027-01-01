import { reveal } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";

export async function insights(browser, url, width = 390, height = 844) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: "zh-CN",
    isMobile: true,
    hasTouch: true,
    reducedMotion: width === 412 ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const find = (s) => page.locator(s),
    button = (name) =>
      page
        .getByRole("button", { name, exact: typeof name === "string" })
        .last(),
    click = (name) => button(name).click();
  const shots = process.env.SCREENSHOTS;
  async function capture(name) {
    await page.waitForTimeout(320);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      name,
    );
    if (shots) {
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: shots + "/" + width + "-" + name + ".png",
      });
    }
  }
  async function exportFile() {
    const waiting = page.waitForEvent("download");
    await click("导出 JSON");
    const download = await waiting;
    assert.match(download.suggestedFilename(), /^WorthIt-\d{8}T\d{6}Z\.json$/);
    return JSON.parse(await readFile(await download.path(), "utf8"));
  }
  const load = (raw) =>
    find(".preferences input[type=file]").setInputFiles({
      name: "same.json",
      mimeType: "application/json",
      buffer: Buffer.from(raw),
    });
  const confirm = () => click("确认替换本机数据");
  await page.goto(url);
  await reveal(page);
  await click("统计");
  await button("去记一物").waitFor();
  await click("设置");
  await capture("settings");
  assert.ok(
    await find(".nav").evaluate(
      (el) => el.getBoundingClientRect().bottom <= innerHeight,
    ),
  );
  await click("归属与分类");
  for (const name of ["出行", "通勤"]) {
    await click("新增分类");
    await page.getByLabel("分类名称").fill(name);
    await click("唱片");
    await click("浅紫");
    await click("保存分类");
    // The next category derives its order from the refreshed list.
    await button(name).waitFor();
  }
  await click("上移通勤");
  await find('button[aria-label="上移通勤"]:disabled').waitFor();
  await click("通勤");
  await page.getByLabel("分类名称").fill("旅行");
  await click("保存分类");
  await click("返回设置");
  await click("手感与卡面");
  await click("$");
  await page.getByRole("switch", { name: "触觉反馈" }).click();
  await page
    .getByRole("switch", { name: "触觉反馈", checked: false })
    .waitFor();
  await page.reload();
  await reveal(page);
  await click("设置");
  await click("归属与分类");
  await capture("categories");
  await click("返回设置");
  await click("本地备份");
  const snap = await exportFile();
  assert.equal(snap.version, 9);
  assert.deepEqual(snap.settings, {
    baseCurrency: "CNY",
    investmentsEnabled: true,
    cardMaterialEnabled: true,
    hapticsEnabled: false,
    downloadLanes: 16,
    themeMode: "dark",
    currencySymbol: "$",
  });
  const travel = snap.categories.find((c) => c.name === "旅行");
  assert.equal(travel.order, 7);
  assert.equal(travel.icon, "hobby");
  const year = new Date().getFullYear();
  const row = {
    currency: "CNY",
    fxRateToBase: "1",
    baseCurrency: "CNY",
    itemKind: "durable",
    name: "耳机",
    ownerId: "self",
    tags: [],
    id: "a",
    purchasePrice: 90000,
    categoryId: "digital",
    purchaseDate: year + "-01-01",
    channel: "官网",
    status: "active",
    createdAt: 1,
    updatedAt: 1,
  };
  snap.items = [
    row,
    {
      ...row,
      name: "车票",
      purchasePrice: 60000,
      id: "b",
      categoryId: travel.id,
    },
    {
      ...row,
      id: "c",
      name: "相机",
      status: "sold",
      soldDate: row.purchaseDate,
      resalePrice: 62000,
      purchasePrice: 60000,
    },
    {
      ...row,
      id: "d",
      name: "旧物",
      purchaseDate: year - 1 + "-01-01",
      purchasePrice: 0,
    },
  ];
  await load(
    JSON.stringify({
      ...snap,
      items: [{ ...row, imageDataUrl: "data:image/png;base64,AAAA" }],
    }),
  );
  await page.getByText(/无法恢复/).waitFor();
  await load("{");
  await page.getByText(/无法恢复/).waitFor();
  snap.cashFlows = [
    {
      id: "resale:c",
      linkedItemId: "c",
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
      ownerId: "self",
      tags: [],
      amountCents: 62000,
      direction: "income",
      category: "resale",
      date: row.purchaseDate,
    },
  ];
  await load(JSON.stringify(snap));
  await page.getByText(/same.json/).waitFor();
  await capture("preview");
  await click("取消");
  assert.equal((await exportFile()).items.length, 0);
  await load(JSON.stringify(snap));
  await confirm();
  await reveal(page);
  await click(/已恢复 4 件物品/);
  await click("统计");
  const total = () => find(".kpi .sr-only").first().textContent();
  assert.equal(await total(), "$1,500.00");
  await find(".shareRow").first().click();
  await page.getByText("60%", { exact: true }).first().waitFor();
  await capture("category");
  await click("统计筛选");
  await click("全部含已出退役");
  await click("应用");
  assert.equal(await total(), "$2,100.00");
  assert.equal(
    await find(".shareRow[aria-pressed=true] .sr-only").textContent(),
    "$1,500.00",
  );
  await click("在物品库查看");
  assert.equal(await find(".card:visible").count(), 2);
  await click("返回统计");
  await click("统计筛选");
  await click("全部时间");
  await click("应用");
  await click(year + " 年");
  await click("2 月");
  await page.getByText("本月没有购入记录").waitFor();
  await click("1 月");
  await find(".trend").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await capture("trend");
  await click("陪伴最久");
  await find(".insights section")
    .last()
    .evaluate((e) => e.scrollIntoView({ block: "end" }));
  await capture("ranking");
  await find(".rankRow").last().click();
  await click("已出闲置");
  assert.equal(
    await find(".settlement em")
      .allTextContents()
      .then((a) => a.join("")),
    "",
  );
  await find(".settlement input[name=refund]").fill("12");
  assert.ok(
    await button("确认已出").evaluate(
      (b) => b.getBoundingClientRect().bottom <= window.innerHeight + 1,
    ),
  );
  await click("取消");
  await page.keyboard.press("Escape");
  await click("设置");
  await click("归属与分类");
  await click("删除旅行");
  await click("移入其他并删除");
  await click("返回设置");
  await click("本地备份");
  const moved = await exportFile();
  assert.equal(moved.items.find((i) => i.id === "b").categoryId, "other");
  await load(JSON.stringify({ ...snap, version: 42 }));
  await page.getByText(/无法恢复/).waitFor();
  assert.deepEqual((await exportFile()).items, moved.items);
  await click("物品");
  await click("新增记录");
  await click("记好物");
  await find(".sheet input[name=name]").fill("会话草稿");
  await click("关闭");
  await button("继续填写").waitFor();
  await find(".card").first().click();
  await click("更多");
  await click("删除");
  await button("撤销").waitFor();
  await click("设置");
  await click("本地备份");
  delete snap.exportedAt;
  delete snap.owners;
  delete snap.categoryAffinity;
  delete snap.tagAffinity;
  for (const key of [
    "engine",
    "cashFlows",
    "holdings",
    "netWorthSnapshots",
    "accounts",
    "pots",
    "potBalances",
    "transfers",
    "adjustments",
    "pools",
    "fxCache",
  ])
    delete snap[key];
  delete row.itemKind;
  delete row.tags;
  delete row.ownerId;
  await load(
    JSON.stringify({
      ...snap,
      version: 1,
      items: [{ ...row, id: "new:durable", purchasePrice: 0 }],
    }),
  );
  await page.getByText("导出时间未提供").waitFor();
  await page.getByText(/将清除 1 份/).waitFor();
  await confirm();
  await reveal(page);
  await click(/已恢复 1 件物品/);
  await button("新增记录").waitFor();
  assert.equal(await button("撤销").count(), 0);
  await click("统计");
  await page.getByText("暂无可计算的占比").waitFor();
  // A valid imported ID may equal the key used for a new item draft.
  await click("物品");
  const old = find('.card[data-item-id="new:durable"]');
  const title = find(".layer:not([inert]) input[name=name]");
  await old.click();
  await click("编辑");
  await title.fill("编辑草稿");
  await click("关闭");
  await click("返回");
  await find(".dock .add").click();
  await click(/^记好物/);
  assert.equal(await title.inputValue(), "");
  await title.fill("新增物品");
  await find(".layer:not([inert]) input[name=paid]").fill("456");
  await click("保存");
  await find(".card").nth(1).waitFor();
  await old.click();
  await click("继续填写");
  assert.equal(await title.inputValue(), "编辑草稿");
  await click("关闭");
  await click("返回");
  await click("设置");
  await click("本地备份");
  const saved = (await exportFile()).items;
  assert.equal(saved.length, 2);
  assert.equal(saved.find((i) => i.id === "new:durable").name, row.name);
  assert.equal(saved.find((i) => i.name === "新增物品").purchasePrice, 45600);
  assert.deepEqual(errors, []);
  console.log(width, "insights & restore passed");
  await page.close();
}
if (import.meta.main) {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  const browser = await chromium.launch();
  try {
    await insights(browser, server.resolvedUrls.local[0]);
  } finally {
    await browser.close();
    await server.close();
  }
}
