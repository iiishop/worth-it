import assert from "node:assert/strict";
// Financial scenarios explicitly opt in after each cold start and restore.
export async function reveal(page) {
  await page.getByRole("button", { name: "显示薪资", exact: true }).click();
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

export async function pickWhileLocked(page, input, file) {
  const waiting = page.waitForEvent("filechooser");
  await input.evaluate((el) => el.click());
  const chooser = await waiting;
  await background(page);
  assert(await chooser.element().evaluate((el) => el.isConnected));
  await chooser.setFiles(file);
  await page.getByText("金额已隐藏").waitFor();
  assert.equal(
    await page.locator(".layer,input:not([type=file]),.fxPortal").count(),
    0,
  );
  assert(!(await page.locator("body").ariaSnapshot()).includes(file.name));
  await reveal(page);
}
