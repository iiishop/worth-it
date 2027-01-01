import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";
import { reveal } from "./reveal.mjs";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const url = server.resolvedUrls.local[0];

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  });
  await context.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const tap = async (...names) => {
    for (const name of names) await button(name).click();
  };
  const field = (name) => page.getByLabel(name, { exact: true });
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.waitForFunction(() =>
        [
          ...document.querySelectorAll(
            ".layer:not([inert]) > [role=dialog],.layer:not([inert])",
          ),
        ].every((el) => getComputedStyle(el).opacity === "1"),
      );
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + name + ".png",
      });
    }
  };

  // Start on 2026-12-25 (Shanghai) to exercise cross-year prepaid + cross-due-date cases.
  await page.clock.setFixedTime(new Date("2026-12-25T02:00:00Z"));
  await page.goto(url, { timeout: 30000 });
  await reveal(page);

  // Seed a synthetic debit wallet with ¥5,000.00.
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(["accounts", "pots", "potBalances"], "readwrite");
    tx.objectStore("accounts").add({
      id: "card-main",
      name: "远山卡",
      last4: "8848",
      type: "debit",
      themeToken: "metal",
      order: 0,
      archived: false,
      isDefault: true,
    });
    tx.objectStore("pots").add({
      id: "pot-main",
      accountId: "card-main",
      isPrimary: true,
      order: 0,
      name: "日常",
      interestMode: "none",
      defaultApyBps: 0,
    });
    tx.objectStore("potBalances").add({
      id: "slot-main",
      potId: "pot-main",
      currency: "CNY",
      balanceCents: 500000,
      updatedAt: 1,
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await reveal(page);

  // 1. Entry from 财务 -> 周期账单: create unpaid custom plan + two same-name "会员" plans.
  await tap("财务", "周期账单");
  await tap("自定义");
  await field("计划名称").fill("临时补给");
  await field("原币金额").fill("50");
  await page.getByRole("combobox", { name: "周期" }).selectOption("days");
  await field("间隔天数").fill("14");
  await field("首扣日").fill("2026-12-28");
  await tap("保存计划");
  await page.locator(".chargeTicket .ticketHead").getByText("临时补给").waitFor();

  // Create first "会员" (monthly, ¥24, autoPost today -> has paid history!).
  await tap("新增");
  await field("计划名称").fill("会员");
  await field("原币金额").fill("24");
  await field("首扣日").fill("2026-12-25");
  await field("到期自动记账").check();
  await tap("保存计划");
  await page.getByText(/已记会员/).first().waitFor();

  // Create second same-name "会员" (quarterly, ¥98, autoPost, due in 2 days -> 2026-12-27).
  await tap("新增");
  await field("计划名称").fill("会员");
  await field("原币金额").fill("98");
  await page.getByRole("combobox", { name: "周期" }).selectOption("quarter");
  await field("首扣日").fill("2026-12-27");
  await page.getByRole("combobox", { name: "提前提醒" }).selectOption("3");
  await field("到期自动记账").check();
  await tap("保存计划");
  await page.locator(".chargeTicket .ticketHead").getByText("会员").waitFor();
  await shot("01-manage-unified");

  // Verify unified 计划管理 section separates single-period actions from pause/end/edit/delete.
  const manage = page.getByRole("region", { name: "计划管理" });
  await manage.waitFor();
  assert(await manage.getByRole("switch", { name: "启用计划" }).isVisible());
  assert(await manage.getByRole("button", { name: "结束计划" }).isVisible());
  assert(await manage.getByRole("button", { name: "编辑计划" }).isVisible());
  assert(await manage.getByRole("button", { name: "删除计划" }).isVisible());

  // 2. Test 结束计划 (cancel no-op, then set endInclusive to 2026-12-27 on same-name "会员" #2).
  await tap("结束计划");
  const endDialog = page.getByRole("dialog", { name: "结束计划" });
  await endDialog.waitFor();
  assert.match(await endDialog.innerText(), /每季 · ¥98\.00/);
  await shot("02-end-plan-sheet");
  await tap("取消");
  await endDialog.waitFor({ state: "detached" });
  assert.equal(await page.getByText(/当前结束日/).count(), 0);

  await tap("结束计划");
  await endDialog.getByLabel("结束日（含当天）").fill("2026-12-27");
  assert.match(await endDialog.innerText(), /2027-03-27 起停止提醒与自动记账/);
  await tap("确认结束");
  await page.getByText(/当前结束日：2026-12-27/).waitFor();

  // 3. Test 暂停 & 恢复 on same-name "会员" #2.
  const toggle = manage.getByRole("switch", { name: "启用计划" });
  await toggle.click();
  const pauseDialog = page.getByRole("dialog", { name: "确认操作" });
  await pauseDialog.waitFor();
  assert.match(await pauseDialog.innerText(), /每季 · ¥98\.00/);
  assert.match(await pauseDialog.innerText(), /暂停 2026-12-27/);
  await tap("确认");
  await page.locator(".chargeTicket").getByText("已暂停").waitFor();
  await toggle.click();
  await tap("确认");
  await page.locator(".chargeTicket").getByText("2 天后").waitFor();

  // 4. Test 暂停计划删除 (unpaid paused plan via 编辑计划 -> 删除此计划 shortcut, cancel no-op, then hard delete).
  await page.locator(".ticketStub button").filter({ hasText: "临时补给" }).click();
  await page.locator(".chargeTicket .ticketHead").getByText("临时补给").waitFor();
  await manage.getByRole("switch", { name: "启用计划" }).click();
  await tap("确认");
  await page.locator(".chargeTicket").getByText("已暂停").waitFor();
  await tap("编辑计划");
  await tap("删除此计划");
  const deleteDialog = page.getByRole("dialog", { name: "确认删除计划" });
  await deleteDialog.waitFor();
  assert.match(await deleteDialog.innerText(), /临时补给/);
  assert.match(await deleteDialog.innerText(), /每 14 天 · ¥50\.00/);
  assert.match(await deleteDialog.innerText(), /已暂停/);
  assert.match(await deleteDialog.innerText(), /未产生已付历史，将直接彻底删除/);
  await shot("03-delete-unpaid-confirm");
  await tap("取消");
  await deleteDialog.waitFor({ state: "detached" });
  await page.locator(".chargeTicket .ticketHead").getByText("临时补给").waitFor();

  await tap("删除计划");
  await deleteDialog.waitFor();
  await tap("确认删除");
  await page.getByText(/已删除「临时补给」/).waitFor();
  assert.equal(await page.getByText("临时补给", { exact: true }).count(), 0);

  // Return to 财务 -> verify return path works cleanly.
  await tap("返回");
  await page.getByRole("button", { name: "周期账单" }).waitFor();

  // 5. Enter same paid "会员" #1 from 账本 -> 流水详情 -> 管理周期计划「会员」.
  await tap("账本");
  await page.getByRole("button", { name: /会员 2 天后续费/ }).waitFor();
  await page.locator(".journal .entry").filter({ hasText: "会员" }).first().click();
  const flowDialog = page.getByRole("dialog", { name: "流水详情" });
  await flowDialog.waitFor();
  await flowDialog.getByRole("button", { name: "管理周期计划「会员」" }).click();
  await page.locator(".chargeTicket .ticketHead").getByText("会员").waitFor();
  await page.locator(".ticketHistory").getByText("2026-12-25").waitFor();

  // Delete paid "会员" #1: cancel first -> unchanged, then confirm archive-delete preserving history.
  await tap("删除计划");
  await deleteDialog.waitFor();
  const paidConfirmText = await deleteDialog.innerText();
  assert.match(paidConfirmText, /每月 · ¥24\.00/);
  assert.match(paidConfirmText, /已有 1 期已付历史/);
  assert.match(paidConfirmText, /移出在用列表/);
  assert.match(paidConfirmText, /不影响其他同名计划/);
  await shot("04-delete-paid-confirm");
  await tap("取消");
  await deleteDialog.waitFor({ state: "detached" });
  await page.locator(".ticketHistory").getByText("2026-12-25").waitFor();

  await tap("删除计划");
  await deleteDialog.waitFor();
  await tap("确认删除并保留历史");
  await page.getByText(/已移出「会员」/).waitFor();

  // Verify same-name "会员" #2 is still active in-use, while "会员" #1 moved to 已删除计划（保留历史）.
  await page.locator(".chargeTicket .ticketHead").getByText("会员").waitFor();
  assert.match(await page.locator(".chargeTicket").innerText(), /2026-12-27/);
  const archivedSummary = page.locator(".archivedPlans summary");
  await archivedSummary.waitFor();
  assert.match(await archivedSummary.innerText(), /已删除计划（保留历史）· 1/);
  await archivedSummary.click();
  await page.locator(".archivedPlanRow").first().click();
  await page.locator(".archivedTicket").getByText("已删除 · 保留历史").waitFor();
  await page.locator(".ticketHistory").getByText("2026-12-25").waitFor();
  await shot("05-archived-history");

  // Return to 账本 -> verify returned cleanly to 账本 & FlowDetail now opens archived plan history!
  await tap("返回");
  await page.locator(".journal .entry").filter({ hasText: "会员" }).first().click();
  await flowDialog.getByRole("button", { name: "查看已删除计划「会员」" }).click();
  await page.locator(".archivedTicket").getByText("已删除 · 保留历史").waitFor();
  await tap("返回");
  await page.getByRole("button", { name: "管理周期扣费" }).waitFor();

  // 6. Seed a prepaid future-service-period plan ("房租", firstDue 2027-01-01, paid on 2026-12-25).
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const key = JSON.stringify(["charge", "prepaid-rent", "2027-01-01"]);
    const tx = db.transaction(
      ["charges", "postings", "cashFlows", "potBalances"],
      "readwrite",
    );
    tx.objectStore("charges").add({
      id: "prepaid-rent",
      name: "房租",
      ownerId: "self",
      potBalanceId: "slot-main",
      firstDue: "2027-01-01",
      unit: "month",
      amountMinor: 310000,
      currency: "CNY",
      shareBps: 10000,
      active: true,
      autoPost: true,
      skip: [],
      remindDays: 3,
    });
    tx.objectStore("postings").add({
      kind: "charge",
      periodKey: key,
      sourceId: "prepaid-rent",
      date: "2027-01-01",
      end: "2027-02-01",
      skipped: false,
      currency: "CNY",
      amountMinor: 310000,
      shareBps: 10000,
      amount: 310000,
      fx: {
        baseCurrency: "CNY",
        fxRateToBase: "1",
        source: "同币",
        date: "2026-12-25",
        manual: false,
      },
    });
    tx.objectStore("cashFlows").add({
      id: "auto:" + key,
      periodKey: key,
      direction: "living",
      category: "recurring",
      date: "2027-01-01",
      ownerId: "self",
      potBalanceId: "slot-main",
      tags: [],
      note: "房租 · 提前付款",
      amountCents: 310000,
      shareBps: 10000,
      currency: "CNY",
      baseCurrency: "CNY",
      fxRateToBase: "1",
    });
    const balanceStore = tx.objectStore("potBalances");
    const slot = await new Promise((resolve) => {
      const r = balanceStore.get("slot-main");
      r.onsuccess = () => resolve(r.result);
    });
    balanceStore.put({
      ...slot,
      balanceCents: slot.balanceCents - 310000,
      updatedAt: Date.now(),
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });

  // Reload and delete prepaid "房租" from 账本 -> 管理周期扣费.
  await page.reload();
  await reveal(page);
  await tap("账本", "管理周期扣费");
  await page.locator(".ticketStub button").filter({ hasText: "房租" }).click();
  await page.locator(".ticketHistory").getByText(/已提前付 · 服务 2027-01-01 起/).waitFor();
  await tap("删除计划");
  await deleteDialog.waitFor();
  assert.match(await deleteDialog.innerText(), /已提前支付但服务尚未开始：2027-01-01/);
  await tap("确认删除并保留历史");
  await page.getByText(/已移出「房租」/).waitFor();
  await tap("返回");

  // 7. Advance clock across 2026-12-27 ("会员" #2 due) and 2027-01-01 ("房租" prepaid service starts)
  // and 2027-02-02 (past next nominal due dates of deleted "会员" #1 & deleted "房租").
  await page.clock.setFixedTime(new Date("2027-01-05T02:00:00Z"));
  await page.reload();
  await reveal(page);
  await tap("账本");
  // No reminder banner for deleted plans or ended plan.
  assert.equal(await page.locator(".chargeHint").count(), 0);
  // Check statistics -> 总账视角 shows ¥100.00 daily amortization from prepaid 房租 (3100/31) + ¥1.09 from 会员 #2 (98/90) + ¥0.77 from 会员 #1 (24/31)!
  await tap("统计", "总账视角");
  const sunrise = page.locator(".living .sunrise");
  await sunrise.waitFor();
  assert.match(await sunrise.innerText(), /101\.86/);

  // Cross 2027-02-02: neither deleted "会员" #1 nor deleted "房租" auto-posts; wallet balance unchanged!
  await page.clock.setFixedTime(new Date("2027-02-02T02:00:00Z"));
  await page.reload();
  await reveal(page);
  const dbState = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(
      ["charges", "postings", "cashFlows", "potBalances"],
      "readonly",
    );
    const [charges, postings, flows, slots] = [
      "charges",
      "postings",
      "cashFlows",
      "potBalances",
    ].map((t) => tx.objectStore(t).getAll());
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    return {
      charges: charges.result.map((c) => ({
        id: c.id,
        name: c.name,
        deletedAt: c.deletedAt ?? null,
        endInclusive: c.endInclusive ?? null,
      })),
      postingCount: postings.result.length,
      flowCount: flows.result.length,
      balanceCents: slots.result.find((s) => s.id === "slot-main").balanceCents,
    };
  });
  // Exact 3 flows: 会员 #1 (2400) + 会员 #2 (9800, ended 2026-12-27) + 房租 prepaid (310000).
  // Starting 500000 - 2400 - 9800 - 310000 = 177800. Zero extra debits after crossing 2027-01-25 and 2027-02-01!
  assert.equal(dbState.postingCount, 3);
  assert.equal(dbState.flowCount, 3);
  assert.equal(dbState.balanceCents, 177800);
  assert.equal(dbState.charges.filter((c) => !c.deletedAt).length, 1);
  assert.equal(dbState.charges.filter((c) => c.deletedAt).length, 2);
  // Verify per-period reversal still works individually on an archived plan without touching other plans.
  await tap("账本", "管理周期扣费");
  await page.locator(".archivedPlans summary").click();
  await page.locator(".archivedPlanRow").filter({ hasText: "会员" }).click();
  await page.locator(".archivedTicket").getByText("已删除 · 保留历史").waitFor();
  await tap("撤销入账");
  await page.locator(".ticketHistory").getByText(/已冲正 · 保留分摊/).waitFor();
  const afterReverse = await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("WorthIt");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(["potBalances", "cashFlows"], "readonly");
    const [slots, flows] = ["potBalances", "cashFlows"].map((t) =>
      tx.objectStore(t).getAll(),
    );
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    return {
      balanceCents: slots.result.find((s) => s.id === "slot-main").balanceCents,
      flowCount: flows.result.length,
    };
  });
  // Reversing the 2400-cent period credits back 2400 cents -> 177800 + 2400 = 180200 and appends 1 reversal flow.
  assert.equal(afterReverse.balanceCents, 180200);
  assert.equal(afterReverse.flowCount, 4);
  assert.deepEqual(errors, []);
  console.log("DEA-1143 plan lifecycle E2E passed:", dbState, afterReverse);
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
