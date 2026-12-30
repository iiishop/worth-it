import assert from "node:assert/strict";

async function seed() {
  const db = await new Promise((resolve) => {
    const req = indexedDB.open("WorthIt");
    req.onsuccess = () => resolve(req.result);
  });
  const tx = db.transaction(
    ["items", "cashFlows", "accounts", "pots", "potBalances", "charges"],
    "readwrite",
  );
  const add = (table, row) => tx.objectStore(table).add(row);
  const day = (offset) =>
    new Date(Date.now() + 28800000 + offset * 86400000)
      .toISOString()
      .slice(0, 10);
  const date = day(0);
  const old = date.slice(0, 7) + "-01";
  const previous = new Date(Date.parse(old) - 86400000)
    .toISOString()
    .slice(0, 10);
  const base = {
    currency: "CNY",
    baseCurrency: "CNY",
    fxRateToBase: "1",
    ownerId: "self",
    tags: [],
  };
  const item = {
    ...base,
    itemKind: "durable",
    isReceivedGift: false,
    status: "active",
    categoryId: "digital",
    channel: "线下",
    createdAt: 1,
    updatedAt: 1,
    purchaseDate: date,
  };
  add("items", {
    ...item,
    id: "lunch",
    name: "午餐",
    potBalanceId: "日常",
    itemKind: "instant",
    quickPreset: "lunch",
    purchasePrice: 1800,
  });
  add("items", { ...item, id: "audio", name: "耳机", purchasePrice: 15000 });
  add("accounts", {
    id: "bank",
    name: "远山",
    last4: "0311",
    type: "debit",
    themeToken: "metal",
    isDefault: true,
    archived: false,
    order: 0,
  });
  for (const [order, name] of ["主余额", "日常"].entries()) {
    add("pots", {
      id: name,
      name,
      accountId: "bank",
      isPrimary: !order,
      interestMode: "none",
      defaultApyBps: 0,
      order,
    });
    add("potBalances", {
      id: name,
      potId: name,
      currency: "CNY",
      balanceCents: 0, // Cleared, so the account can be archived with its history.
      updatedAt: 1,
    });
  }
  add("cashFlows", {
    ...base,
    id: "pay",
    date,
    direction: "income",
    category: "salary",
    amountCents: 100000,
    potBalanceId: "主余额",
  });
  add("cashFlows", {
    ...base,
    id: "loss",
    date,
    direction: "non_living_outflow",
    category: "investment_loss",
    amountCents: 500,
  });
  add("cashFlows", {
    ...base,
    id: "fee",
    date: previous,
    direction: "living",
    category: "recurring",
    periodKey: "fee",
    amountCents: 2400,
    shareBps: 10000,
    potBalanceId: "日常",
    note: "会员",
  });
  add("cashFlows", {
    ...base,
    id: "refund",
    date: previous,
    direction: "income",
    category: "refund",
    amountCents: 100,
    linkedItemId: "audio",
  });
  add("charges", {
    id: "next",
    ownerId: "self",
    name: "续订",
    firstDue: day(1),
    unit: "month",
    amountMinor: 2400,
    currency: "CNY",
    shareBps: 10000,
    active: true,
    autoPost: false,
    skip: [],
    remindDays: 2,
  });
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
  db.close();
  return previous.slice(0, 7);
}

export async function ledgerTrace(page) {
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const tap = async (...names) => {
    for (const name of names) await button(name).tap();
  };
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.waitForTimeout(550);
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/trace-" + name + ".png",
      });
    }
  };
  const row = (text) =>
    page.locator(".journal .entry").filter({ hasText: text });
  const detail = page.getByRole("dialog", { name: "流水详情" });
  await button("账本").waitFor();
  await tap("账本", "管理周期扣费", "返回");
  await button("本月还没记账 · 记一笔").waitFor();
  const month = await page.evaluate(seed);
  await page.reload();
  await tap("账本");
  await row("工资").waitFor();
  await shot("month");
  assert.deepEqual(
    await page.locator(".flowTotals .sr-only").allTextContents(),
    ["¥827.00", "¥1,000.00", "¥168.00"],
  );
  await row("工资").tap();
  await detail.getByText(/0311.*主余额.*CNY/).waitFor();
  await shot("income");
  assert.match(await detail.innerText(), /收款账户[\s\S]*0311.*主余额.*CNY/);
  await tap("完成");
  await row("投资亏损").tap();
  await shot("unlinked");
  assert.match(await detail.innerText(), /只记账/);
  assert.doesNotMatch(await detail.innerText(), /0311/);
  await tap(
    "完成",
    "今天收起提醒",
    "选择月份",
    month,
    "支出",
    "全部类型",
    "周期扣费",
  );
  await tap("搜索物品");
  await page.getByLabel("搜索名称、渠道或标签").fill("会员");
  await tap("完成");
  const retained = async () => {
    await row("会员").waitFor();
    assert.equal(await page.locator(".journal .entry").count(), 1);
    assert.match(await button("选择月份").innerText(), new RegExp(month));
    assert.equal(await button("支出").getAttribute("aria-pressed"), "true");
    await button("周期扣费").waitFor();
    assert.match(await page.locator(".summaryLine").innerText(), /会员/);
  };
  await row("会员").tap();
  await detail.getByText(/0311.*日常.*CNY/).waitFor();
  await shot("fee");
  assert.match(await detail.innerText(), /付款账户[\s\S]*0311.*日常.*CNY/);
  await tap("完成", "管理周期扣费", "返回");
  await retained();
  await page.getByRole("button", { name: /今天实际支出.*168/ }).tap();
  const list = page.getByRole("dialog", { name: "今天实际支出" });
  await shot("today");
  assert.equal(await list.locator(".entry").count(), 2);
  assert.match(
    await list.locator(".entry").filter({ hasText: "午餐" }).innerText(),
    /0311.*日常.*CNY/,
  );
  // The first frame after the sheet leaves must already cover the prior month.
  await page.evaluate(() => {
    window.ledgerFrames = [];
    function sample() {
      if (
        !document.querySelector('[aria-label="今天实际支出"][role="dialog"]')
      ) {
        const panel = document.querySelector('[data-detail-id="audio"]');
        window.ledgerFrames.push(
          panel ? getComputedStyle(panel.parentElement).opacity : "ledger",
        );
        if (panel) return;
      }
      requestAnimationFrame(sample);
    }
    sample();
  });
  await list.locator(".entry").filter({ hasText: "耳机" }).tap();
  await page.waitForFunction(() =>
    window.ledgerFrames.some((f) => f !== "ledger"),
  );
  assert.deepEqual(await page.evaluate(() => window.ledgerFrames), ["1"]);
  await button("返回").waitFor();
  await shot("item");
  await tap("返回");
  await retained();
  await shot("return");
  await tap("清除筛选", "入账");
  await row("退款").tap();
  await tap("查看关联物品", "返回");
  await row("退款").waitFor();
  assert.equal(await button("入账").getAttribute("aria-pressed"), "true");
  assert.match(await button("选择月份").innerText(), new RegExp(month));

  await tap("卡包", "管理", "归档", "确认归档");
  await page.locator(".wi-empty").waitFor();
  await shot("archived");
  await page.reload();
  await tap("账本");
  await row("午餐")
    .getByText(/0311.*日常.*CNY/)
    .waitFor();
  await shot("archived-item");
  await tap("选择月份", month);
  await row("会员").tap();
  await detail.getByText(/0311.*日常.*CNY/).waitFor();
  await shot("archived-fee");
  await tap("完成", "极速记一笔", "午餐");
  await page
    .locator(".quickCard")
    .getByText(/只记账/)
    .waitFor();
  assert.equal(
    await page.locator(".quickCard").getAttribute("aria-hidden"),
    "false",
  );
  await shot("archived-payment");
  await page.reload();
  await tap("账本", "卡包", "管理", "恢复账户");
  await page.locator(".wi-management section", { hasText: "默认" }).waitFor();
  await page.reload();
  await tap("账本", "选择月份", month);
  await row("会员").tap();
  await detail.getByText(/0311.*日常.*CNY/).waitFor();
  await shot("restored-fee");
}
