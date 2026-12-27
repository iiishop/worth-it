// Financial scenarios explicitly opt in after each cold start and restore.
export async function reveal(page) {
  await page.getByRole("button", { name: "显示薪资", exact: true }).click();
}
