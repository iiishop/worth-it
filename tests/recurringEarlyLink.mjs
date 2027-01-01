import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];

const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  timezoneId: "Asia/Shanghai",
  reducedMotion: "reduce",
});
await context.route("**/*", (r) =>
  r.request().url().startsWith(url) ? r.continue() : r.abort(),
);
const page = await context.newPage();
page.setDefaultTimeout(6000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

const button = (name) => page.getByRole("button", { name, exact: true }).last();
const tap = async (...names) => {
  for (const name of names) await button(name).click();
};
const field = (name) => page.getByLabel(name, { exact: true });
const shot = async (name) => {
  if (!process.env.SCREENSHOTS) return;
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".layer:not([inert])")].every(
      (el) => parseFloat(getComputedStyle(el).opacity) >= 0.99,
    ),
  );
  await page.waitForTimeout(180);
  await page.screenshot({
    path: `${process.env.SCREENSHOTS}/${name}.png`,
  });
};

const readDb = () =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const stores = ["charges", "postings", "cashFlows", "items", "potBalances"];
    const tx = db.transaction(stores);
    const out = {};
    for (const s of stores) out[s] = tx.objectStore(s).getAll();
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    return Object.fromEntries(stores.map((s) => [s, out[s].result]));
  });

const seedSyntheticFixture = () =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(
      ["accounts", "pots", "potBalances", "charges"],
      "readwrite",
    );
    tx.objectStore("accounts").put({
      id: "acc-synth",
      name: "储蓄卡",
      type: "debit",
      last4: "2027",
      themeToken: "metal",
      order: 0,
      archived: false,
      isDefault: true,
    });
    tx.objectStore("pots").put({
      id: "pot-synth",
      accountId: "acc-synth",
      name: "主余额",
      defaultApyBps: 0,
      interestMode: "none",
      isPrimary: true,
      order: 0,
    });
    tx.objectStore("potBalances").put({
      id: "slot-cny",
      potId: "pot-synth",
      currency: "CNY",
      balanceCents: 1000000, // ¥10,000.00
      updatedAt: 1,
    });
    const base = {
      ownerId: "self",
      potBalanceId: "slot-cny",
      currency: "CNY",
      shareBps: 10000,
      autoPost: true,
      active: true,
      skip: [],
    };
    const rules = [
      {
        ...base,
        id: "rent-plan",
        name: "房租",
        categoryId: "home",
        amountMinor: 200000,
        firstDue: "2027-01-01",
        unit: "month",
        remindDays: 3,
      },
      {
        ...base,
        id: "util-plan",
        name: "水电费",
        categoryId: "home",
        amountMinor: 18000,
        firstDue: "2027-01-05",
        unit: "month",
        remindDays: 2,
      },
      {
        ...base,
        id: "mem-monthly",
        name: "会员",
        categoryId: "digital",
        amountMinor: 2500,
        firstDue: "2027-01-02",
        unit: "month",
        remindDays: 2,
      },
      {
        ...base,
        id: "mem-quarterly",
        name: "会员",
        categoryId: "digital",
        amountMinor: 6800,
        firstDue: "2027-01-10",
        unit: "quarter",
        remindDays: 2,
      },
      {
        ...base,
        id: "park-14d",
        name: "物业停车",
        categoryId: "other",
        amountMinor: 14000,
        firstDue: "2027-01-03",
        unit: "days",
        step: 14,
        remindDays: 2,
      },
    ];
    for (const r of rules) tx.objectStore("charges").put(r);
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });

const reopenAt = async (isoUtc) => {
  await page.clock.setFixedTime(new Date(isoUtc));
  await page.reload();
  await reveal(page);
};

try {
  // Start on 2026-12-25 10:00 Shanghai (02:00 UTC).
  await page.clock.setFixedTime(new Date("2026-12-25T02:00:00Z"));
  await page.goto(url, { timeout: 30000 });
  await reveal(page);
  await seedSyntheticFixture();
  await reopenAt("2026-12-25T02:00:00Z");

  // 1. 「＋ → 日常收支」: Cross-year early rent payment (unique auto-match)
  await page.locator(".dock .add").click();
  await page.getByRole("dialog", { name: "新增记录" }).waitFor();
  await page.getByRole("heading", { name: "新建周期计划" }).waitFor();
  await tap("日常收支");
  await page.locator("input[name=name]").fill("房租");
  await page.locator("input[name=paid]").fill("2000");
  const linkBar = page.locator(".recurringLinkBar").last();
  await linkBar.getByText("房租 · 2027-01-01 期").waitFor();
  await linkBar.getByText("提前付款").waitFor();
  await shot("01-daily-auto-match-rent");
  await tap("记一笔");
  await page.getByText(/已记房租 · 2027-01-01 期（实付 2026-12-25）/).waitFor();

  let state = await readDb();
  assert.equal(state.potBalances[0].balanceCents, 800000);
  assert.equal(state.items.length, 0);
  assert.equal(state.postings.length, 1);
  assert.equal(state.cashFlows.length, 1);
  assert.equal(state.cashFlows[0].date, "2026-12-25");
  assert.equal(state.postings[0].date, "2027-01-01");
  assert.equal(state.postings[0].paidDate, "2026-12-25");

  // Inspect FlowDetail from Ledger (账本) -> verify separate paidDate, dueDate, service interval.
  await tap("账本");
  await page.locator(".journal .entry").filter({ hasText: "房租" }).click();
  const flowDialog = page.getByRole("dialog", { name: "流水详情" });
  await flowDialog.waitFor();
  const flowText = await flowDialog.innerText();
  assert.match(flowText, /实付日期[\s\S]*2026-12-25/);
  assert.match(flowText, /计划到期日[\s\S]*2027-01-01 · 提前付款/);
  assert.match(flowText, /服务区间[\s\S]*2027-01-01 至 2027-01-31/);
  await shot("02-flow-detail-dates");
  await tap("完成");

  // 2. Duplicate-name plans ("会员") -> MUST NOT auto-select; show chooser!
  await page.locator(".dock .add").click();
  await tap("日常收支");
  await page.locator("input[name=name]").fill("会员");
  await page.locator("input[name=paid]").fill("25");
  await page.locator(".recurringLinkBar.choose").getByText("找到 2 个周期计划，请手动选择").waitFor();
  await shot("03-duplicate-name-choose");
  await tap("选择期次");
  const picker = page.getByRole("dialog", { name: "关联周期账单" });
  await picker.waitFor();
  await picker.getByText("2027-01-02 期 · 提前付款（至 2027-02-01）").waitFor();
  await picker.getByText("2027-01-10 期 · 提前付款（至 2027-04-09）").waitFor();
  await picker.getByRole("button", { name: /2027-01-02 期/ }).click();
  await page.locator(".recurringLinkBar").getByText("会员 · 2027-01-02 期").waitFor();
  // Cancel link -> reverts cleanly to ordinary expense; close without writing.
  await page.getByRole("button", { name: "取消关联周期账单" }).click();
  await page.locator(".recurringLinkBar").waitFor({ state: "detached" });
  await tap("放弃草稿");
  await tap("确认放弃");
  assert.equal((await readDb()).postings.length, 1);

  // 3. Variable-amount utility bill via Quick (极速记一笔): ¥235.60 != plan ¥180.00
  await page.locator(".dock .add").click();
  await tap("极速记一笔");
  const noteInput = page.getByLabel("快捷备注");
  await noteInput.click();
  await noteInput.fill("水电费");
  await tap("完成备注");
  for (const k of ["2", "3", "5", ".", "6"]) await tap(k);
  await page.locator(".recurringLinkBar").getByText("水电费 · 2027-01-05 期").waitFor();
  await page.locator(".recurringLinkMeta").getByText(/仅按本期实付，不改后续价格/).waitFor();
  await shot("04-quick-variable-utility");
  await tap("记一笔");
  await page.getByText(/已记水电费 · 2027-01-05 期（实付 2026-12-25）/).waitFor();

  state = await readDb();
  assert.equal(state.potBalances[0].balanceCents, 800000 - 23560);
  assert.equal(
    state.charges.find((c) => c.id === "util-plan").amountMinor,
    18000,
  );

  // 4. Already-recorded ordinary expense -> link to custom 14-day plan ("物业停车") with ZERO double debit + undo + re-link!
  await page.locator(".dock .add").click();
  await tap("日常收支");
  await page.locator("input[name=name]").fill("临时车位转账");
  await page.locator("input[name=paid]").fill("140");
  await tap("记一笔");
  await page.locator(".journal .entry").filter({ hasText: "临时车位转账" }).waitFor();
  const balanceAfterOrdinary = (await readDb()).potBalances[0].balanceCents;
  assert.equal(balanceAfterOrdinary, 800000 - 23560 - 14000);

  // Open existing ordinary expense -> link to 物业停车 (14-day cycle)
  await page.locator(".journal .entry").filter({ hasText: "临时车位转账" }).click();
  await page.getByRole("button", { name: "关联到周期账单" }).click();
  const existingDlg = page.getByRole("dialog", { name: "关联已有支出到周期账单" });
  await existingDlg.waitFor();
  await existingDlg.getByRole("button", { name: /2027-01-03 期/ }).click();
  await existingDlg.getByText(/钱包不重复扣款/).waitFor();
  await shot("05-link-existing-expense");
  await existingDlg.getByRole("button", { name: "确认关联" }).click();
  await page.getByText(/已关联至 物业停车 · 2027-01-03 期（未重复扣款）/).waitFor();

  state = await readDb();
  assert.equal(state.potBalances[0].balanceCents, balanceAfterOrdinary);
  assert.equal(state.items.length, 0);
  assert.equal(state.postings.length, 3);

  // Undo link -> restores original ordinary item without touching wallet!
  await page.locator(".island button").filter({ hasText: "撤销" }).first().click();
  await page.locator(".journal .entry").filter({ hasText: "临时车位转账" }).waitFor();
  state = await readDb();
  assert.equal(state.potBalances[0].balanceCents, balanceAfterOrdinary);
  assert.equal(state.items.length, 1);
  assert.equal(state.postings.length, 2);

  // Re-link after undo -> succeeds cleanly!
  await page.locator(".journal .entry").filter({ hasText: "临时车位转账" }).click();
  await page.getByRole("button", { name: "关联到周期账单" }).click();
  await page.getByRole("dialog", { name: "关联已有支出到周期账单" }).getByRole("button", { name: /2027-01-03 期/ }).click();
  await page.getByRole("dialog", { name: "关联已有支出到周期账单" }).getByRole("button", { name: "确认关联" }).click();
  await page.getByText(/已关联至 物业停车 · 2027-01-03 期（未重复扣款）/).waitFor();
  assert.equal((await readDb()).potBalances[0].balanceCents, balanceAfterOrdinary);

  // 5. Direct early payment from 周期账单 (Tickets) for monthly "会员" (2027-01-02)
  await tap("财务");
  await tap("周期账单");
  const frontText = await page.locator(".chargeTicket .ticketHead").innerText();
  if (!frontText.includes("会员")) {
    await page
      .locator(".ticketStub button")
      .filter({ hasText: "会员" })
      .first()
      .click();
  }
  await tap("提前记已付");
  const payDlg = page.getByRole("dialog", { name: "记录本期已付" });
  await payDlg.waitFor();
  await payDlg.getByText(/原服务区间 2027-01-02 至 2027-02-01/).waitFor();
  await shot("06-tickets-early-pay");
  await payDlg.getByRole("button", { name: "确认记已付" }).click();
  await page.locator(".ticketHistory").getByText(/已付（提前 · 实付 2026-12-25）/).waitFor();
  await tap("返回");

  const finalDecBalance = (await readDb()).potBalances[0].balanceCents;
  assert.equal(finalDecBalance, balanceAfterOrdinary - 2500);

  // 6. Check 2026-12-30 (within rent's 3-day remind window) -> NO rent reminder!
  await reopenAt("2026-12-30T02:00:00Z");
  await tap("账本");
  const hint = page.locator(".chargeHint");
  if (await hint.count()) {
    assert.doesNotMatch(await hint.innerText(), /房租/);
  }

  // 7. Cross-year reopen on 2027-01-01 -> NO double debit, rent amortization active!
  await reopenAt("2027-01-01T02:00:00Z");
  state = await readDb();
  assert.equal(
    state.potBalances[0].balanceCents,
    finalDecBalance,
    "2027-01-01 reopen must not double-debit pre-paid rent",
  );
  assert.equal(
    state.cashFlows.filter((f) => f.periodKey?.includes("rent-plan")).length,
    1,
  );
  await tap("统计");
  await tap("总账视角");
  const fixedRow = page.locator(".startup-row").filter({ hasText: "固定开支" });
  await fixedRow.waitFor();
  await fixedRow.getByText("+¥64.52").waitFor();
  await shot("07-cross-year-jan1-amortization");

  // 8. Reopen on 2027-01-03 -> custom 14-day parking (¥140 / 14 = ¥10.00/day) activates too!
  await reopenAt("2027-01-03T02:00:00Z");
  state = await readDb();
  assert.equal(
    state.potBalances[0].balanceCents,
    finalDecBalance,
    "2027-01-03 reopen must not double-debit pre-paid parking or member",
  );

  // 9. Reopen on 2027-01-30 -> reminder for NEXT rent period (2027-02-01) fires normally!
  await reopenAt("2027-01-30T02:00:00Z");
  await tap("账本");
  await page.locator(".chargeHint").waitFor();
  assert.match(await page.locator(".chargeHint").innerText(), /房租|即将到期/);

  assert.deepEqual(errors, []);
  console.log("DEA-1142 recurring early payment & linking E2E passed");
} finally {
  await browser.close();
  await server.close();
}
