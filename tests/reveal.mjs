import assert from "node:assert/strict";
// Existing scenarios call this after startup or restore. Never unlock for them.
export async function reveal(page) {
  await page.locator("main").waitFor({ state: "attached" });
  assert.equal(
    await page.locator(".payEye,.wi-locked,.earnings-mask").count(),
    0,
  );
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /金额已隐藏|薪资已隐藏/,
  );
}

export async function background(page) {
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

export async function pickAcrossBackground(page, input, file) {
  const waiting = page.waitForEvent("filechooser");
  await input.evaluate((el) => el.click());
  const chooser = await waiting;
  await background(page);
  assert(await chooser.element().evaluate((el) => el.isConnected));
  await chooser.setFiles(file);
  await reveal(page);
}
