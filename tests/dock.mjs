import assert from "node:assert/strict";

export async function dock(page) {
  const reduced = await page.evaluate(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  // Give the empty library a real scroll range without changing other ledger fixtures.
  const spacer = await page.addStyleTag({
    content: "main { min-height: 2200px }",
  });
  await page.evaluate(() => scrollTo(0, 1000));
  const traces = await page.evaluate(async (reduced) => {
    const frame = () => new Promise(requestAnimationFrame);
    const nav = document.querySelector(".dock .nav");
    const buttons = nav.querySelectorAll("button");
    function sample() {
      const pill = nav.querySelector(".pill").getBoundingClientRect();
      const active = nav
        .querySelector('[aria-pressed="true"]')
        .getBoundingClientRect();
      const add = document.querySelector(".dock .add");
      return {
        scroll: scrollY,
        y: pill.y + pill.height / 2,
        x: pill.x + pill.width / 2,
        target: active.x + active.width / 2,
        width: nav.getBoundingClientRect().width,
        left: nav.getBoundingClientRect().left,
        opacity: add ? Number(getComputedStyle(add).opacity) : 0,
        size: add?.getBoundingClientRect().width ?? 0,
      };
    }
    async function switchTab(index) {
      const samples = [sample()];
      buttons[index].click();
      const start = performance.now();
      do {
        await frame();
        samples.push(sample());
      } while (performance.now() - start < (reduced ? 180 : 600));
      return samples;
    }
    await frame();
    return [await switchTab(1), await switchTab(2), await switchTab(0)];
  }, reduced);
  if (process.env.DOCK_TRACE)
    for (const frames of traces) {
      const values = (key) => frames.map((f) => f[key]);
      console.log(
        "dock",
        page.viewportSize().width,
        frames.length,
        "scroll",
        frames[0].scroll,
        frames.at(-1).scroll,
        "Y",
        Math.min(...values("y")),
        Math.max(...values("y")),
        "opacity",
        values("opacity")
          .slice(0, 16)
          .map((v) => v.toFixed(2))
          .join(" "),
        "width",
        values("width").slice(0, 16).map(Math.round).join(" "),
      );
    }
  assert.equal(traces[0][0].scroll, 1000);
  assert.equal(traces[0].at(-1).scroll, 0);
  assert.equal(traces[2].at(-1).scroll, 1000);
  assert.equal(new Set(traces.flat().map((f) => f.y)).size, 1);
  for (const frames of traces) {
    const last = frames.at(-1);
    assert.ok(Math.abs(last.x - last.target) < 0.1);
    const moving = frames
      .slice(1)
      .filter(
        (f) => Math.abs(f.x - last.x) > 1 && Math.abs(f.x - frames[0].x) > 1,
      );
    assert.ok(reduced ? !moving.length : moving.length > 1);
  }
  for (const frames of [traces[0], traces[2]]) {
    const intermediate = frames.filter(
      (f) => f.opacity > 0 && f.opacity < 1 && f.size > 0 && f.size < 56,
    );
    const resizing = frames.filter((f) =>
      ["width", "left"].some(
        (key) =>
          Math.abs(f[key] - frames[0][key]) > 1 &&
          Math.abs(f[key] - frames.at(-1)[key]) > 1,
      ),
    );
    assert.ok(
      reduced
        ? frames.every((f) => !f.size || f.size === 56) && !resizing.length
        : intermediate.length > 1 && resizing.length > 1,
    );
  }
  assert.deepEqual(
    traces.map((f) => f.at(-1).size),
    [0, 0, 56],
  );
  if (!reduced) {
    // Reverse while the old press still owns pointer capture.
    const add = page.locator(".dock .add");
    const box = await add.boundingBox();
    await page.mouse.move(box.x + 28, box.y + 28);
    await page.mouse.down();
    const result = await page.evaluate(async () => {
      const tabs = document.querySelectorAll(".dock .nav button");
      const button = document.querySelector(".dock .add");
      tabs[1].click();
      await new Promise(requestAnimationFrame);
      const blocked =
        button.disabled &&
        getComputedStyle(button).pointerEvents === "none" &&
        button.dataset.holding === "false";
      button.click();
      await new Promise(requestAnimationFrame);
      tabs[0].click();
      await new Promise(requestAnimationFrame);
      return {
        blocked,
        reused:
          button === document.querySelector(".dock .add") && !button.disabled,
      };
    });
    assert.deepEqual(result, { blocked: true, reused: true });
    await page.waitForTimeout(500);
    await page.mouse.up();
    assert.equal(await page.locator(".sheet").count(), 0);
    assert.equal(await add.count(), 1);
    assert.equal(
      await add.evaluate((el) => el.getBoundingClientRect().width),
      56,
    );
    assert.equal(
      await page.locator(".dock [aria-pressed=true]").innerText(),
      "物品",
    );
  }
  await spacer.evaluate((el) => el.remove());
}
