import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
const routes = {
  ledger: ".flowSummary",
  draft: ".quick",
  currency: ".fxPortal .fxBody",
};

// Inert elements are excluded from hit testing. Inspect Chromium's actual
// paint order without making either surface interactive to measure it.
async function paintOrder(cdp, selector) {
  const {
    documents: [{ nodes, layout }],
    strings,
  } = await cdp.send("DOMSnapshot.captureSnapshot", {
    computedStyles: [],
    includePaintOrder: true,
  });
  function order(className) {
    const index = nodes.attributes.findIndex((attrs) =>
      attrs.some(
        (id, i) =>
          strings[id] === "class" &&
          strings[attrs[i + 1]]?.split(" ").includes(className),
      ),
    );
    const box = layout.nodeIndex.indexOf(index);
    assert(box >= 0, className + " must have a layout box during exit");
    return layout.paintOrders[box];
  }
  const layers = [order(selector.split(".").at(-1)), order("payPage")];
  assert(layers[0] < layers[1], JSON.stringify(layers));
  return layers;
}

async function check(route, selector, relock) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(4000);
  const cdp = await page.context().newCDPSession(page);
  const tap = async (...names) => {
    for (const name of names)
      await page.getByRole("button", { name, exact: true }).last().click();
  };
  await page.goto(server.resolvedUrls.local[0]);
  await tap("显示薪资", "账本");
  if (route !== "ledger") {
    await tap("极速记一笔", "午餐", "5", "4", "3", "2");
    if (route === "currency") await tap("记账币种 CNY");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  }
  await page.locator("main .payLink:visible").click();
  if (route !== "ledger") await tap("显示薪资");
  await page.getByLabel("税后到手").fill("1234.56");
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".payPage").closest(".detail"))
        .opacity === "1",
  );
  await page.getByRole("button", { name: "返回", exact: true }).evaluate(
    (button, { selector, relock }) =>
      new Promise((resolve) => {
        window.samples = [];
        const start = performance.now();
        button.click();
        function read() {
          const panel = document.querySelector(".payPage")?.closest(".detail");
          if (!panel) {
            resolve();
            return;
          }
          const dest = document.querySelector(selector);
          const control = dest?.querySelector("button");
          control?.focus({ preventScroll: true });
          const box = control?.getBoundingClientRect();
          const hit =
            box &&
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
          const frame = {
            ms: Math.round(performance.now() - start),
            opacity: Number(getComputedStyle(panel).opacity),
            visible: !!dest?.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            }),
            inert: !!dest?.closest("[inert]"),
            hidden: !!dest?.closest("[aria-hidden=true]"),
            focus: !!dest?.contains(document.activeElement),
            hit: !!dest?.contains(hit),
          };
          window.samples.push(frame);
          if (window.samples.length === 1) {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "9" }));
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape" }),
            );
            resolve();
          }
          if (relock && window.samples.length === 2)
            window.dispatchEvent(new Event("pagehide"));
          if (relock && window.samples.length >= 2)
            frame.redacted =
              !document.querySelector(
                ".flowSummary,.quick,.fxPortal,.payPage input,.payChart,.payRail",
              ) && !/1234\.56|5432|¥/.test(document.body.innerHTML);
          requestAnimationFrame(read);
        }
        requestAnimationFrame(read);
      }),
    { selector, relock },
  );
  const paint = relock ? null : await paintOrder(cdp, selector);
  await page.locator(".payPage").waitFor({ state: "detached" });
  const frames = await page.evaluate(() => window.samples);
  console.log(JSON.stringify({ route, relock, paint, frames }));
  assert(frames.some((f) => f.opacity < 0.05));
  const visible = relock ? frames.slice(0, 2) : frames;
  assert(
    visible.every(
      (f) => f.visible && f.inert && f.hidden && !f.focus && !f.hit,
    ),
  );
  if (relock) {
    assert(frames.length >= 2 && frames.slice(1).every((f) => f.redacted));
    assert.equal(await page.locator(selector).count(), 0);
    await tap("显示薪资");
  }
  await page.locator(selector).waitFor();
  assert(await page.locator(selector).evaluate((el) => !el.closest("[inert]")));
  if (route !== "ledger")
    assert.equal(
      await page.locator(".quick .readout button").textContent(),
      "5432",
    );
  await page.close();
}
try {
  for (const relock of [false, true])
    for (const [route, selector] of Object.entries(routes))
      await check(route, selector, relock);
} finally {
  await browser.close();
  await server.close();
}
