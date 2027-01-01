import { reveal } from "./reveal.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const directions = ["living", "income", "non_living_outflow"];
const maskedPrompt =
  "导出脱敏备份？将排除薪资、奖金、相关流水、净资产快照、卡包及账户关联。取消可选择完整备份。";
const fullPrompt =
  "确认导出完整明文备份？文件包含薪资和财务数据、账户、尾号、余额及所列卡面，请妥善保管。\n";

async function exportJson(page, mode = "plain") {
  const prompts = {
    plain: [],
    cancel: [maskedPrompt, fullPrompt],
    masked: [maskedPrompt],
    full: [maskedPrompt, fullPrompt],
  }[mode];
  const seen = [];
  let unexpected = false;
  const onDialog = (dialog) => {
    const expected = prompts[seen.length];
    seen.push([dialog.type(), dialog.message()]);
    if (dialog.type() !== "confirm" || dialog.message() !== expected)
      unexpected = true;
    if (unexpected) return dialog.dismiss();
    return mode === "masked" || (mode === "full" && expected === fullPrompt)
      ? dialog.accept()
      : dialog.dismiss();
  };
  const downloads = [];
  const onDownload = (file) => downloads.push(file);
  const button = page.getByRole("button", { name: "导出 JSON", exact: true });
  page.on("dialog", onDialog);
  page.on("download", onDownload);
  try {
    if (mode === "cancel") {
      await button.click();
      await page.getByText("已取消保存", { exact: true }).waitFor();
      assert.equal(downloads.length, 0);
      return;
    }
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      button.click(),
    ]);
    const data = JSON.parse(await readFile(await file.path(), "utf8"));
    assert.equal(downloads.length, 1);
    assert.equal(data.engine.redacted, mode === "masked");
    assert.equal(data.engine.containsSalary, mode === "full");
    return data;
  } finally {
    page.off("dialog", onDialog);
    page.off("download", onDownload);
    assert.deepEqual(
      seen,
      prompts.map((message) => ["confirm", message]),
      `Unexpected backup dialog sequence (${mode})`,
    );
  }
}

async function roundTrip(quick, target) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const click = (name) => button(name).click();
  const paid = page.locator("input[name=paid]");
  const check = async () => {
    assert.equal(
      await page.locator(".fxLine .sr-only").textContent(),
      "¥90.00",
    );
    assert.match(
      await page.locator(".fxLine").innerText(),
      /1 USD = 7\.20 CNY/,
    );
    assert.equal(
      quick ? await button("清空金额").textContent() : await paid.inputValue(),
      "12.50",
    );
  };
  try {
    await page.route("https://api.frankfurter.dev/**", (route) =>
      route.abort(),
    );
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    if (quick) {
      await click("账本");
      await click("极速记一笔");
      await click("午餐");
    } else {
      await click("新增记录");
      await click("记好物");
      await click("更换类型");
      await click("即时消费");
      await click("确认切换");
      await page.locator("input[name=name]").fill("合成午餐");
    }
    await click(quick ? "记账币种 CNY" : "购入币种 CNY");
    await page.locator(".fxOption").filter({ hasText: "USD" }).click();
    if (quick) for (const key of "12.50") await click(key);
    else await paid.fill("12.50");
    await click("微调汇率");
    await page.locator(".fxBody input").fill("7.20");
    await click("应用本笔");
    await page.locator(".fxBody").waitFor({ state: "detached" });
    await check();
    for (const index of [1, 2, 0, target]) {
      if (!quick) await click("更换类型");
      await page.locator(".directions button").nth(index).click();
      if (!quick) await click("确认切换");
      await check();
    }
    if (quick)
      assert.equal(
        await page
          .locator(".quick button.primary .wheelGroup")
          .first()
          .textContent(),
        (target === 1 ? "+" : "−") + "USD 12.50",
      );
    if (process.env.SCREENSHOTS) {
      await page.locator(".fxLine").scrollIntoViewIfNeeded();
      await page.screenshot({
        path:
          process.env.SCREENSHOTS +
          "/360-" +
          (quick ? "quick" : "full") +
          "-" +
          directions[target] +
          ".png",
      });
    }
    await button(["记一笔", "记入账", "记非消费出账"][target]).evaluate(
      (el) => {
        el.click();
        el.click();
      },
    );
    await button("撤销").waitFor();
    await page.reload();
    await reveal(page);
    await click("账本");
    await page.locator(".entry").waitFor();
    assert.equal(await page.locator(".entry").count(), 1);
    assert.deepEqual(
      await page.locator(".flowTotals .sr-only").allTextContents(),
      [
        target === 1 ? "¥90.00" : "−¥90.00",
        target === 1 ? "¥90.00" : "¥0.00",
        target === 0 ? "¥90.00" : "¥0.00",
      ],
    );
    if (target === 2)
      assert.equal(
        await page.locator(".deduction .sr-only").textContent(),
        "¥90.00",
      );
    await click("设置");
    await click("本地备份");
    if (target === 1) {
      await exportJson(page, "cancel");
      const masked = await exportJson(page, "masked");
      assert.deepEqual([masked.items.length, masked.cashFlows.length], [0, 0]);
    }
    const { items, cashFlows } = await exportJson(
      page,
      target === 1 ? "full" : "plain",
    );
    assert.deepEqual(
      [items.length, cashFlows.length],
      target === 0 ? [1, 0] : [0, 1],
    );
    const row = items[0] ?? cashFlows[0];
    assert.deepEqual(
      [
        row.currency,
        row.baseCurrency,
        row.fxRateToBase,
        row.purchasePrice ?? row.amountCents,
      ],
      ["USD", "CNY", "7.20", 1250],
    );
    if (target) assert.equal(row.direction, directions[target]);
    else assert.equal(row.itemKind, "instant");
    assert.deepEqual(errors, []);
    console.log(
      quick ? "quick" : "editor",
      directions[target],
      "USD 12.50 x 7.20, single write, totals passed",
    );
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-350));
    throw e;
  } finally {
    await page.close();
  }
}
async function staleFlow() {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  try {
    await context.route("https://api.frankfurter.dev/**", (r) => r.abort());
    const draft = await context.newPage();
    const settings = await context.newPage();
    const click = (page, name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    context.setDefaultTimeout(5000);
    await draft.goto(server.resolvedUrls.local[0]);
    await reveal(draft);
    for (const label of ["账本", "极速记一笔", "入账", "5"])
      await click(draft, label);
    await settings.goto(server.resolvedUrls.local[0]);
    await reveal(settings);
    await click(settings, "财务");
    await click(settings, "币种与汇率");
    await click(settings, "主币种 CNY");
    await settings.locator(".fxOption").filter({ hasText: "USD" }).click();
    await click(settings, "应用主币种");
    await settings.getByRole("button", { name: "主币种 USD" }).waitFor();
    await click(draft, "记入账");
    await draft.getByText(/记录已改变/).waitFor();
    await click(settings, "返回财务");
    await click(settings, "设置");
    await click(settings, "本地备份");
    const data = await exportJson(settings);
    assert.equal(data.settings.baseCurrency, "USD");
    assert.equal(data.items.length + data.cashFlows.length, 0);
    console.log("stale income refused after cross-window base switch");
  } finally {
    await context.close();
  }
}
try {
  await staleFlow();
  for (const quick of [true, false])
    for (const target of directions.keys()) await roundTrip(quick, target);
} finally {
  await browser.close();
  await server.close();
}
