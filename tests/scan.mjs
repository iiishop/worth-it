import { mkdtemp, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reveal, pickAcrossBackground } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const scenario of [
    "京东",
    "correct",
    "淘宝",
    "拼多多",
    "闲鱼",
    "切换",
    "payment",
    "takeout",
    "camera",
    "warm",
  ]) {
    console.log("vision", scenario);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((scenario) => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 800;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 480, 800);
      ctx.fillStyle = "blue";
      ctx.fillRect(22, 176, 80, 80);
      ctx.fillStyle = "cyan";
      ctx.fillRect(38, 192, 48, 48);
      {
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 480, 800);
        for (const [x, y, color] of [
          [36, 122, "blue"],
          [58, 254, "red"],
        ]) {
          ctx.fillStyle = color;
          ctx.fillRect(x, y, 76, 76);
          ctx.fillStyle = "gold";
          ctx.fillRect(x + 22, y + 22, 32, 32);
        }
      }
      const dataUrl = canvas.toDataURL();
      window.syntheticOrder = dataUrl;
      window.cancelled = [];
      let wake,
        queue =
          ["京东", "camera"].includes(scenario) ||
          sessionStorage.coldAcknowledged
            ? []
            : [{ id: "cold", dataUrl }];
      window.sendImage = (id) => {
        queue.push({ id, dataUrl });
        wake();
        wake();
      };
      window.acks = [];
      window.jobs = [];
      window.androidBridge = {};
      window.Capacitor = {
        PluginHeaders: [
          "App",
          "OrderScreenshot",
          "VisionHttp",
          ...(scenario === "京东" ? ["VisionPicker"] : []),
          "Haptics",
          "AppUpdater",
          "CapacitorHttp",
          "WindowTheme",
        ].map((name) => ({
          name,
          methods: [
            "addListener",
            "removeListener",
            "peekScreenshot",
            "acknowledgeScreenshot",
            "request",
            "cancel",

            "capturePhoto",
            "select",
            "impact",
            "notification",
            "getInstalledVersion",
            "get",
            "downloadApk",
            "cancelDownload",
            "installApk",
            "apply",
          ].map((name) => ({
            name,
            rtype: name === "addListener" ? "callback" : "promise",
          })),
        })),
        nativeCallback(plugin, method, opts, cb) {
          if (plugin === "OrderScreenshot") wake = cb;
          if (plugin === "AppUpdater") window.progress = cb;
          return "1";
        },
        async nativePromise(plugin, method, opts) {
          if (plugin === "VisionPicker" && method === "select") {
            window.picks = (window.picks ?? 0) + 1;
            return window.picks === 1 ? {} : { dataUrl };
          }
          if (method === "getInstalledVersion")
            return { versionName: "1.1.0", versionCode: 2 };
          if (plugin === "CapacitorHttp" && method === "get") {
            const name = "WorthIt-v1.2.0-release.apk";
            return {
              status: 200,
              data: {
                draft: false,
                prerelease: false,
                tag_name: "v1.2.0",
                body: "合成更新",
                assets: [
                  {
                    name,
                    size: 123456,
                    digest: "sha256:" + "a".repeat(64),
                    browser_download_url:
                      "https://github.com/iiishop/worth-it/releases/download/v1.2.0/" +
                      name,
                  },
                ],
              },
            };
          }
          if (method === "downloadApk") {
            window.lanes = opts.lanes;
            window.progress({
              totalBytes: 123456,
              downloadedBytes: 100,
              percent: 1,
              activeLanes: opts.lanes,
              speedBytesPerSec: 120000,
            });
            return new Promise((resolve, reject) => {
              window.finish = () => resolve({ filePath: "verified" });
              window.cancel = reject;
            });
          }
          if (method === "cancelDownload") window.cancel(Error("cancelled"));
          if (method === "installApk") {
            window.installed = opts.filePath;
            return { needsPermission: true };
          }
          if (method === "capturePhoto") {
            return new Promise((resolve) => {
              window.finishCapture = (accept) =>
                resolve(accept ? { dataUrl } : {});
            });
          }
          if (method === "peekScreenshot") return queue[0] ?? {};
          if (method === "acknowledgeScreenshot") {
            window.acks.push(opts.id);
            if (opts.id === "cold") sessionStorage.coldAcknowledged = "1";
            queue.shift();
          }
          if (plugin === "VisionHttp" && method === "cancel") {
            window.cancelled.push(opts.requestId);
            return {};
          }
          if (plugin === "VisionHttp" && method === "request") {
            const request = JSON.parse(opts.body);
            if (
              opts.url !== "https://example.org/v1/chat/completions" ||
              request.model !== "fixture" ||
              !request.messages[0].content[1].image_url.url.startsWith(
                "data:image/jpeg;base64,",
              )
            )
              throw Error();
            return new Promise((resolve) =>
              window.jobs.push((value, status = 200) =>
                resolve({
                  status,
                  body: JSON.stringify({
                    choices: [{ message: { content: JSON.stringify(value) } }],
                  }),
                }),
              ),
            );
          }
          return {};
        },
      };
    }, scenario);
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    const field = (n) =>
      page.locator(".layer:not([inert]) input[name=" + n + "]");
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).last();
    const click = (name) => button(name).click();
    const twice = (name) =>
      button(name).evaluate((b) => {
        b.click();
        b.click();
      });
    const send = async (n) => {
      await page
        .getByText(/example.org.*fixture/)
        .first()
        .waitFor();
      assert.equal(await page.evaluate(() => window.jobs.length), n);
      await twice("发送并识别");
      await page.waitForFunction((n) => window.jobs.length === n + 1, n);
    };
    const respond = (i, data, status = 200) =>
      page.evaluate(
        ([i, data, status]) => window.jobs[i](data, status),
        [i, data, status],
      );
    const stored = () =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            const req = indexedDB.open("WorthIt");
            req.onsuccess = () => {
              const db = req.result;
              const all = db.transaction("items").objectStore("items").getAll();
              all.onsuccess = () => resolve(all.result);
              db.close();
            };
          }),
      );
    const waitName = (name) =>
      page.waitForFunction(
        (name) => document.querySelector("input[name=name]")?.value === name,
        name,
      );
    const file = {
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        await page.evaluate(() => window.syntheticOrder.split(",")[1]),
        "base64",
      ),
    };
    if (scenario === "京东") {
      await click("新增记录");
      await click("记好物");
      await click("导入链接或图片");
      await click("从相册选图");
      await page.waitForFunction(() => window.picks === 1);
      assert.equal(await page.locator(".visionPrompt").count(), 0);
      await click("从相册选图");
      await page.waitForFunction(() => window.picks === 2);
    }
    if (scenario === "camera") {
      await click("新增记录");
      await click("记好物");
      await click("导入链接或图片");
      await click("拍实物");
      await page.waitForFunction(() => !!window.finishCapture);
      await page.evaluate(() => window.finishCapture(true));
    }
    await page.getByText(/未配置视觉服务/).waitFor();
    assert.equal(await page.evaluate(() => window.jobs.length), 0);
    await page.getByLabel("服务地址").fill("https://example.org/v1");
    await page.getByLabel("模型", { exact: true }).fill("fixture");
    await page.getByLabel("API 密钥").fill("synthetic");
    await click("保存视觉配置");
    const multi = scenario === "切换";
    const channel = multi || scenario === "correct" ? "京东" : scenario;
    const first = {
      name: "琉璃描笔",
      skuSpec: "长锋",
      imageRegion: { x: 0.075, y: 0.1525, width: 0.15, height: 0.09 },
    };
    const second = {
      name: "硫化砚台",
      skuSpec: "小号",
      imageRegion: { x: 0.125, y: 0.32, width: 0.15, height: 0.09 },
    };
    const daysAgo = (days) =>
      page.evaluate((n) => {
        const date = new Date();
        date.setDate(date.getDate() - n);
        return date.toLocaleDateString("sv-SE");
      }, days);
    const date =
      scenario === "correct"
        ? await daysAgo(3)
        : channel === "拼多多"
          ? "2026-01-01"
          : "2026-01-03";
    const cents =
      { 京东: 4160, 淘宝: 25960, 闲鱼: 67980, 拼多多: 1890 }[channel] ?? 8800;
    const order = {
      kind: "order",
      items: multi ? [first, second] : [first],
      currency: "CNY",
      paidAmount: scenario === "correct" ? "399" : String(cents / 100),
      orderDate: "2026-01-01",
      paidDate: channel === "拼多多" ? null : date,
      channel,
      sensitiveRegions: [],
    };
    await send(0);
    if (scenario === "warm") {
      await field("paid").fill("17");
      await respond(0, {
        ...order,
        items: [{ ...first, titleTruncated: true }],
      });
      await waitName(first.name);
      await click("微调裁剪");
      await click("放大");
      await click("用作封面");
      await page.evaluate(() => window.sendImage("warm"));
      await click("用于当前草稿");
      await send(1);
      await click("停止识别");
      await send(2);
      await respond(2, {}, 503);
      await page.getByText(/暂不可用/).waitFor();
      assert.equal(await field("name").inputValue(), first.name);
      await send(3);
      await click("导入链接或图片");
      await pickAcrossBackground(page, page.getByLabel("选择识图图片"), file);
      await send(4);
      await respond(4, { kind: "photo", items: [{ name: "相机" }] });
      await waitName("相机");
      await respond(1, order);
      await respond(3, order);
      assert.equal(await page.evaluate(() => window.cancelled.length), 2);
      assert.equal(await field("paid").inputValue(), "17");
      assert.equal(await field("name").inputValue(), "相机");
      assert.deepEqual(await page.evaluate(() => window.acks), [
        "cold",
        "warm",
      ]);
      await page.evaluate(() =>
        ["A", "B", "C", "D", "overflow"].forEach(window.sendImage),
      );
      await page.waitForFunction(() => window.acks.length === 7);
      await page
        .locator(".sheet")
        .getByText(/部分图片未接收/)
        .waitFor();
      await click("知道了");
      for (let i = 5; i < 9; i++) {
        await click("用于当前草稿");
        await send(i);
        await respond(i, {
          ...order,
          items: [{ ...first, name: "商品" + i }, second],
        });
        await waitName("商品" + i);
        assert.equal(await field("paid").inputValue(), "17");
      }
      assert.equal(await page.getByText("用于当前草稿").count(), 0);
      await page.locator(".extra summary").click();
      await click("放弃草稿");
      await click("确认放弃");
      await click("查看");
      await click("立即更新");
      await page.getByText("16 线程加速").waitFor();
      await click("取消下载");
      await page.getByText("已取消下载").waitFor();
      assert.equal(await page.evaluate(() => window.installed), undefined);
      await click("立即更新");
      await page.getByText("16 线程加速").waitFor();
      await page.evaluate(() => window.finish());
      await page.getByText("去系统设置").waitFor();
      assert.equal(await page.evaluate(() => window.installed), "verified");
      await click("暂不安装");
    } else if (["payment", "takeout"].includes(scenario)) {
      const coffee = scenario === "payment";
      const name = coffee ? "示例咖啡店" : "午餐";
      await respond(0, {
        kind: scenario,
        storeName: name,
        items: [],
        paidAmount: "18.50",
        currency: "CNY",
        paidDate: "2026-02-03",
        occurredTime: coffee ? "09:05" : "12:15",
        quickPreset: coffee ? "coffee" : "lunch",
      });
      await waitName(name);
      assert.equal(await field("paid").inputValue(), "18.50");
      assert.equal(await field("date").inputValue(), "2026-02-03");
      await field("paid").fill("17");
      await twice("记一笔");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await page.reload();
      await reveal(page);
      const items = await stored();
      assert.equal(items.length, 1);
      assert.equal(items[0].purchasePrice, 1700);
      await click("账本");
      await click("选择月份");
      await click("2026-02");
      await page.locator(".entry").click();
      await page
        .locator(".detail")
        .getByText(coffee ? /09:05/ : /12:15/)
        .waitFor();
    } else {
      const camera = scenario === "camera";
      await respond(
        0,
        camera
          ? { kind: "photo", items: [first], sensitiveRegions: [] }
          : order,
      );
      await waitName(first.name);
      const cover = page.locator(".preview img").first();
      const color = () =>
        cover.evaluate(async (img) => {
          await img.decode();
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          const [r, , b] = ctx.getImageData(5, 5, 1, 1).data;
          return [img.naturalWidth, img.naturalHeight, r > b ? "red" : "blue"];
        });
      assert.deepEqual(await color(), [72, 72, "blue"]);
      if (multi) {
        assert.equal(await field("paid").inputValue(), "");
        await click("2 · 硫化砚台");
        await waitName(second.name);
        assert.deepEqual(await color(), [72, 72, "red"]);
        await field("skuSpec").fill("手改");
        await click("1 · 琉璃描笔");
        await waitName(first.name);
        await click("2 · 硫化砚台");
        await waitName(second.name);
      }
      if (scenario === "correct") {
        assert.equal(await field("paid").inputValue(), "399.00");
        await click("核对原图");
        const original = page.getByAltText("当前识图原图");
        await original.waitFor();
        assert.ok(
          await page
            .locator(".goodsHeader")
            .evaluate(
              (header) =>
                header.querySelector("h2").getBoundingClientRect().right <
                header.querySelector(".goodsEntryTools").getBoundingClientRect()
                  .left,
            ),
        );
        assert.equal(
          await original.evaluate(
            (img) =>
              img.clientHeight <= img.closest(".orderImage").clientHeight,
          ),
          true,
        );
        await click("放大查看");
        assert.equal(
          await original.evaluate(
            (img) => img.clientHeight > img.closest(".orderImage").clientHeight,
          ),
          true,
        );
        await click("查看全图");
        await page.keyboard.press("Escape");
        await click("核对实付");
        assert(
          await field("paid").evaluate((el) => document.activeElement === el),
        );
        await click("核对原图");
        await click("修改实付");
        for (const digit of "369") await click(digit);
        assert.equal(await field("paid").inputValue(), "369");
        const estimate = page.locator(".goodsEstimate .money .sr-only");
        assert.match(await estimate.innerText(), /123/);
        await field("date").click();
        const earlier = await daysAgo(4);
        if (date.slice(0, 7) !== earlier.slice(0, 7)) await click("上个月");
        await click(earlier);
        assert.match(await estimate.innerText(), /92.25/);
        await field("date").click();
        if (date.slice(0, 7) !== earlier.slice(0, 7)) await click("下个月");
        await click(date);
        const oldCover = await cover.getAttribute("src");
        const chooser = page.waitForEvent("filechooser");
        await click("封面操作");
        await click("从相册换图");
        await (await chooser).setFiles([]);
        assert.equal(await cover.getAttribute("src"), oldCover);
        assert.equal(await field("paid").inputValue(), "369");
        await click("核对原图");
        await page.getByAltText("当前识图原图").waitFor();
        await click("返回填写");
      }
      if (camera || multi) await field("paid").fill("17");
      const image = await cover.getAttribute("src");
      await twice("保存");
      await page.locator(".card img").waitFor();
      await page.reload();
      await reveal(page);
      await page.locator(".card img").waitFor();
      const rows = await stored();
      assert.equal(rows.length, 1);
      const [row] = rows;
      if (!camera) {
        assert.equal(row.channel, channel);
        assert.equal(row.purchaseDate, date);
      }
      assert.equal(row.name, multi ? second.name : first.name);
      assert.equal(row.skuSpec, multi ? "手改" : "长锋");
      assert.equal(
        row.purchasePrice,
        multi || camera ? 1700 : scenario === "correct" ? 36900 : cents,
      );
      assert.ok(row.imageDataUrl === image);
      assert.equal(await page.evaluate(() => window.jobs.length), 0);
      if (camera) {
        await page.locator(".card").click();
        const picker = page.getByLabel("选择商品截图");
        await pickAcrossBackground(page, picker, file);
        await send(0);
        await click("停止识别");
        await send(1);
        await respond(1, { amount: "12.80", currency: "CNY" });
        await page.getByText(/截图识别 · 请核对价格/).waitFor();
        await respond(0, { amount: "99", currency: "CNY" });
        await twice("采用现价");
        await page
          .locator(".priceTrend output")
          .filter({ hasText: "截图识别 · ¥12.80" })
          .waitFor();
        await click("更新现价");
        await page.getByLabel("现价 · 清空可移除").fill("");
        await click("保存现价");
        await button("更新现价").waitFor();
        await page.reload();
        await reveal(page);
        await page.locator(".card").click();
        await page
          .locator(".priceTrend output")
          .filter({ hasText: "截图识别 · ¥12.80" })
          .waitFor();
        assert.equal(await page.evaluate(() => window.jobs.length), 0);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  // Exercise the web fallback and real localStorage without a native bridge.
  const web = await browser.newPage({ viewport: { width: 390, height: 844 } });
  web.setDefaultTimeout(6000);
  let requests = 0;
  await web.route("https://example.org/**", (route) => {
    requests++;
    return route.abort();
  });
  await web.goto(server.resolvedUrls.local[0]);
  await reveal(web);
  const tap = (label) =>
    web.getByRole("button", { name: label, exact: true }).last().click();
  await tap("设置");
  await tap("视觉服务");
  await web.getByLabel("服务地址").fill("https://example.org/v1");
  await web.getByLabel("模型", { exact: true }).fill("fixture");
  await web.getByLabel("API 密钥").fill("synthetic");
  await tap("保存视觉配置");
  await web
    .getByText(/已保存到本机/)
    .first()
    .waitFor();
  await web.reload();
  await reveal(web);
  await tap("新增记录");
  await tap("记好物");
  const file = {
    name: "cover.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      await web.evaluate(
        () => document.createElement("canvas").toDataURL().split(",")[1],
      ),
      "base64",
    ),
  };
  await web.getByLabel("从相册选图").setInputFiles(file);
  await web.locator(".preview img").waitFor();
  await web.locator("input[name=name]").fill("手工记录");
  await web.locator("input[name=paid]").fill("23");
  await tap("保存");
  await web.locator(".card img").waitFor();
  await web.reload();
  await reveal(web);
  await web.locator(".card img").click();
  assert.equal(requests, 0);
  // Confirm the exact picture that was previewed, even after a picker revokes its file.
  const directory = await mkdtemp(join(tmpdir(), "worthit-"));
  const path = join(directory, "fixture.png");
  try {
    await writeFile(path, file.buffer);
    await web.getByLabel("选择商品截图").setInputFiles(path);
    await web.waitForFunction(
      () => document.querySelector(".visionPrompt img")?.naturalWidth === 300,
    );
    await unlink(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  await web
    .getByText(/example.org.*fixture/)
    .first()
    .waitFor();
  assert.equal(requests, 0);
  await tap("发送并识别");
  await web.getByText(/无法连接视觉服务/).waitFor();
  assert.equal(requests, 1);
  await web.getByRole("button", { name: "发送并识别" }).waitFor();
  await tap("放弃此图");
  await tap("返回");
  await tap("设置");
  await tap("视觉服务");
  await tap("清除视觉配置");
  assert.equal(
    await web.evaluate(() => localStorage.getItem("worthit.vision.v1")),
    null,
  );
  await web.close();
} finally {
  await browser.close();
  await server.close();
}
