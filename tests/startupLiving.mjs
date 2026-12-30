import assert from "node:assert/strict";

export async function checkLiving(page, day) {
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  async function tap(...names) {
    for (const name of names) await button(name).click();
  }
  await tap("极速记一笔", "午餐", "1", "8", "记一笔");
  await page.locator(".islands .island").first().waitFor();
  await tap("新增记录", "记好物");
  await page.locator("input[name=name]").fill("合成耳机");
  await page.locator("input[name=paid]").fill("150");
  await page.locator(".editorFields details.extra summary").click();
  await page.getByLabel("自定义标签").fill("试听");
  await tap("添加", "保存");
  await page.locator(".card:visible").first().waitFor();
  await page.reload();
  await tap("统计", "总账视角");
  const living = page.locator(".living");
  const shot = async (name) => {
    if (process.env.STARTUP_SHOTS) {
      await page.waitForTimeout(1200);
      await page.screenshot({
        path: process.env.STARTUP_SHOTS + "/" + name + ".png",
      });
    }
  };
  await shot("estimate");
  assert.equal(
    await living.locator(".startup-total .sr-only").textContent(),
    "¥18.28",
  );
  const today = living.getByRole("button", { name: /今日实际支出/ });
  assert.equal(await today.count(), 1);
  assert.equal(await today.locator(".sr-only").textContent(), "¥168.00");
  assert(
    await today.evaluate(
      (el) => el.getBoundingClientRect().bottom < innerHeight,
    ),
  );
  for (const [kind, title] of [
    ["耐用品", "合成耳机"],
    ["日常消费", "午餐"],
  ]) {
    await living.locator(".startup-row").filter({ hasText: kind }).click();
    const source = page.getByRole("dialog", { name: kind + "来源" });
    await source.locator(".startup-link").filter({ hasText: title }).click();
    await tap("返回");
    await source.waitFor();
    await tap("返回总账");
  }
  async function revisit(scope) {
    const rows = scope.locator("button.line");
    for (const title of ["合成耳机", "午餐"]) {
      await rows.filter({ hasText: title }).click();
      await tap("返回");
      await scope.waitFor();
      assert.equal(await rows.count(), 2);
    }
  }
  await today.click();
  const sheet = page.getByRole("dialog", { name: "今日实际支出" });
  await sheet.waitFor();
  await shot("today");
  await revisit(sheet);
  await tap("返回总账");
  await living.getByRole("button", { name: /历史实付/ }).click();
  const history = living
    .locator("section")
    .filter({ hasText: "本期真实支出" })
    .last();
  for (const [mode, date] of [
    ["按日", day],
    ["按月", day.slice(0, 7)],
  ]) {
    await tap(mode, date);
    await shot(mode);
    await revisit(history);
    assert.equal(await button(date).getAttribute("aria-pressed"), "true");
  }
  await tap("统计筛选", "本年", "#试听", "应用");
  await living
    .locator(".startup-history-scope")
    .filter({ hasText: "#试听" })
    .waitFor();
  assert.equal(await today.locator(".sr-only").textContent(), "¥168.00");
  assert.equal(
    await living.locator(".startup-total .sr-only").textContent(),
    "¥18.28",
  );
  assert.equal(
    await living.locator(".totals .sr-only").textContent(),
    "¥150.00",
  );
  const category = living
    .locator(".ledgerCategories button[aria-pressed]")
    .first();
  await category.click();
  await living
    .locator(".ledgerCategories button.line:not([aria-pressed])")
    .first()
    .click();
  await tap("返回");
  assert.equal(await category.getAttribute("aria-pressed"), "true");
  await tap(day.slice(0, 7));
  await history.locator("button.line").click();
  await tap("返回");
  assert.equal(
    await button(day.slice(0, 7)).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await category.getAttribute("aria-pressed"), "true");
  await shot("filtered");
  await today.click();
  await sheet.locator("button.line").nth(1).waitFor();
  await tap("返回总账");
  assert.equal(
    await button(day.slice(0, 7)).getAttribute("aria-pressed"),
    "true",
  );
  await tap("清除分类筛选");
  assert.equal(await category.getAttribute("aria-pressed"), "false");
  await tap("统计筛选", "送女朋友", "应用");
  await today.filter({ hasText: "送女朋友" }).waitFor();
  assert.equal(await today.locator(".sr-only").textContent(), "¥0.00");
  assert.equal(await living.locator(".startup-total").count(), 0);
  assert.equal(await living.locator(".totals .sr-only").textContent(), "¥0.00");
  await today.click();
  await sheet.getByText("今天还没有支出记录").waitFor();
  await tap("返回总账");
}
