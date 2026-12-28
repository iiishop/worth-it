import { reveal, pickWhileLocked } from "./reveal.mjs";
import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();
try {
  for (const [width, height, swap, refund] of [
    ...["京东", "闲鱼", "淘宝", "拼多多", "切换"].map((channel) => [
      390,
      844,
      "orders",
      channel,
    ]),
    ...["人民币", "日元", "USD"].map((unit) => [390, 844, "units", unit]),
    [320, 480, "debit"],
    [360, 780, "debit"],
    [390, 844, "debit"],
    [412, 915, "debit"],
    [360, 780, "uncategorized"],
    [320, 480, "detached"],
    [320, 480, "compact"],
    [320, 480, "payment"],
    [360, 780, "manual-refund", ["当前状态 支付成功（已退款）"]],
    [390, 844, "refund", ["当前状态 已退至原支付方式"]],
    [320, 480, "refund", ["当前状态 支付成功", "实际退款 ¥18.50"]],
    [412, 915, "refund", ["当前状态 支付成功", "已退金额 ¥18.50"]],
    [390, 844, "payment"],
    [320, 480, "takeout"],
    [390, 844, "camera"],
    [320, 480, "receipt"],
    [390, 844, "receipt"],
    [390, 844, true],
    [360, 780],
    [390, 844],
    [412, 915],
    [320, 480],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: width === 412 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((orders) => {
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
      if (orders) {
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
      if (orders) window.syntheticOrder = dataUrl;
      let wake,
        queue = sessionStorage.coldAcknowledged
          ? []
          : [{ id: "cold", dataUrl }];
      window.sendImage = (id) => {
        queue.push({
          id,
          dataUrl:
            id === "swap2"
              ? document.createElement("canvas").toDataURL()
              : dataUrl,
        });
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
          "Haptics",
          "AppUpdater",
          "CapacitorHttp",
          "WindowTheme",
          "ScreenPrivacy",
        ].map((name) => ({
          name,
          methods: [
            "addListener",
            "removeListener",
            "peekScreenshot",
            "acknowledgeScreenshot",
            "recognizeText",
            "imageLabels",
            "capturePhoto",
            "impact",
            "notification",
            "getInstalledVersion",
            "get",
            "downloadApk",
            "cancelDownload",
            "installApk",
            "apply",
            "protect",
            "masked",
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
          if (plugin === "ScreenPrivacy") return;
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
          if (method === "imageLabels")
            return { imageLabels: [{ label: "Portrait", confidence: 0.96 }] };
          if (method === "recognizeText") window.ocrSource = opts.dataUrl;
          if (method === "recognizeText")
            return new Promise((resolve) =>
              // Match receiptSpacing.test.ts: a section break interrupts an otherwise regular column.
              window.jobs.push(
                (photo, quantity = 1, rows, pitch = 0.12, sectionGap = 0) =>
                  resolve({
                    imageWidth: 480,
                    imageHeight: 800,
                    imageLabels: photo
                      ? [{ label: "Camera", confidence: 0.98 }]
                      : [],
                    lines: photo
                      ? []
                      : (
                          rows ?? [
                            "京东",
                            "合成耳机…",
                            "实付款 ¥88",
                            "共" + quantity + "件",
                            "下单时间 2026-01-01",
                          ]
                        ).map((text, i) => ({
                          text,
                          box: {
                            x: 0.35,
                            y: 0.1 + i * pitch + (i >= 5 ? sectionGap : 0),
                            width: 0.45,
                            height: 0.03,
                          },
                        })),
                  }),
              ),
            );
          return {};
        },
      };
    }, swap === "orders");
    await page.goto(server.resolvedUrls.local[0]);
    await reveal(page);
    const field = (n) =>
      page.locator(".layer:not([inert]) input[name=" + n + "]");
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).last().click();
    if (swap === "orders") {
      const multi = refund === "切换";
      const channel = multi ? "京东" : refund;
      const [marker, settlement, cents] = {
        京东: [
          "京东自营",
          ["到手 ¥41.60", "实付款 共减¥4.30 合计¥41.60", "微信支付"],
          4160,
        ],
        闲鱼: [
          "联系卖家",
          ["¥680", "成交价(已到达卖家账户) ¥679.80", "支付宝交易号 SYNTH"],
          67980,
        ],
        淘宝: [
          "淘宝",
          ["商品总价 ¥260", "支付优惠 -¥0.40", "实付款 共减¥0.40 ¥259.60"],
          25960,
        ],
        拼多多: [
          "拼多多",
          ["实付 ¥18.9(免运费)", "多多支付", "银行卡 ¥18.90"],
          1890,
        ],
      }[channel];
      const rows = [
        marker,
        "琉璃描笔",
        "规格:长锋",
        "×1",
        ...(multi ? ["硫化砚台", "规格:小号", "×1", "实付款 ¥27"] : settlement),
        "发货时间 2026-01-05",
        "下单时间 2026-01-01",
        channel === "拼多多" ? "拼单时间 2026-01-02" : "付款时间 2026-01-03",
        "猜你喜欢",
      ];
      await page.waitForFunction(() => window.jobs.length === 1);
      if (channel === "淘宝") {
        await click("停止识别");
        await click("导入链接或图片");
        const url = await page.evaluate(() => window.syntheticOrder);
        await page.locator(".actions input[type=file]").setInputFiles({
          name: "synthetic.png",
          mimeType: "image/png",
          buffer: Buffer.from(url.split(",")[1], "base64"),
        });
        await page.waitForFunction(() => window.jobs.length === 2);
        assert.ok(
          await page.evaluate(() => window.syntheticOrder === window.ocrSource),
        );
      }
      await page.evaluate(
        (rows) => window.jobs.at(-1)(false, 1, rows, 0.055),
        rows,
      );
      const cover = page.locator(".preview img");
      await cover.waitFor();
      const pixel = () =>
        cover.evaluate(async (img) => {
          await img.decode();
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.drawImage(img, 0, 0);
          const [r, , b] = ctx.getImageData(8, 8, 1, 1).data;
          return [img.naturalWidth, img.naturalHeight, b > r ? "blue" : "red"];
        });
      assert.deepEqual(await pixel(), [76, 76, "blue"]);
      assert.equal(await field("name").inputValue(), "琉璃描笔");
      assert.equal(await field("skuSpec").inputValue(), "长锋");
      assert.equal(
        await field("paid").inputValue(),
        multi ? "" : (cents / 100).toFixed(2),
      );
      const date = channel === "拼多多" ? "2026-01-01" : "2026-01-03";
      assert.equal(await field("date").inputValue(), date);
      if (multi) {
        await click("2 · 硫化砚台");
        await page.waitForFunction(
          () => document.querySelector("input[name=skuSpec]").value === "小号",
        );
        assert.deepEqual(await pixel(), [76, 76, "red"]);
        assert.equal(await field("paid").inputValue(), "");
        await field("paid").fill("17");
        await field("skuSpec").fill("手改");
        await click("1 · 琉璃描笔");
        await page.waitForFunction(
          () => document.querySelector("input[name=name]").value === "琉璃描笔",
        );
        assert.deepEqual(await pixel(), [76, 76, "blue"]);
        await click("2 · 硫化砚台");
        await page.waitForFunction(
          () => document.querySelector("input[name=name]").value === "硫化砚台",
        );
        assert.deepEqual(await pixel(), [76, 76, "red"]);
      }
      const image = await cover.getAttribute("src");
      const spec = multi ? "手改" : "长锋";
      assert.equal(await field("skuSpec").inputValue(), spec);
      await page
        .getByRole("button", { name: "保存", exact: true })
        .evaluate((b) => {
          b.click();
          b.click();
        });
      await page.locator(".card img").waitFor();
      await page.reload();
      await reveal(page);
      await page.locator(".card img").waitFor();
      const stored = await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const open = indexedDB.open("WorthIt");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const all = db.transaction("items").objectStore("items").getAll();
              all.onsuccess = () => resolve(all.result);
              all.onerror = () => reject(all.error);
              db.close();
            };
          }),
      );
      assert.equal(stored.length, 1);
      const [row] = stored;
      assert.equal(row.channel, channel);
      assert.equal(row.purchaseDate, date);
      assert.equal(row.name, multi ? "硫化砚台" : "琉璃描笔");
      assert.equal(row.skuSpec, spec);
      assert.equal(row.purchasePrice, multi ? 1700 : cents);
      assert.ok(row.imageDataUrl === image);
      assert.equal(row.cardFinish.portraitProtected, true);
      assert.equal(row.cardFinish.normalStrength, 0);
      assert(!JSON.stringify(row).includes("Portrait"));
      await page.locator(".card").click();
      await page.getByText(spec, { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      console.log(refund, "crop, double submit and reload passed");
      await page.close();
      continue;
    }
    if (swap === "units") {
      await page.waitForFunction(() => window.jobs.length === 1);
      await page.evaluate(
        (unit) =>
          window.jobs[0](false, 1, [
            "京东",
            "合成商品",
            "实付款（" + unit + "）",
            "¥38",
          ]),
        refund,
      );
      await page.waitForFunction(
        () => document.querySelector("input[name=name]")?.value === "合成商品",
      );
      assert.equal(
        await field("paid").inputValue(),
        refund === "人民币" ? "38.00" : "",
      );
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (swap === "debit") {
      const prices = () =>
        page.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const open = indexedDB.open("WorthIt");
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result;
                const rows = db
                  .transaction("items")
                  .objectStore("items")
                  .getAll();
                rows.onsuccess = () =>
                  resolve(rows.result.map((row) => row.purchasePrice));
                rows.onerror = () => reject(rows.error);
                db.close();
              };
            }),
        );
      async function replace(index, debit, label = "订单金额领") {
        if (index) {
          await page.evaluate((n) => window.sendImage("rice" + n), index);
          await click("用于当前草稿");
        }
        await page.waitForFunction((n) => window.jobs.length === n + 1, index);
        await page.evaluate(
          ({ index, debit, label }) =>
            window.jobs[index](false, 1, [
              label === "订单金额领" ? "支付戍功" : "支付成功",
              "青竹饭堂",
              ...debit,
              "支付时间 2026-02-03 12:30:00",
              "支付状态 支付成功",
              label + " ¥25.00",
              "优惠 ¥7.20",
            ]),
          { index, debit, label },
        );
        await field("time").waitFor();
      }
      for (const label of ["消费金额", "支付金额"]) {
        await replace(0, ["-¥17.80"], label);
        assert.equal(await field("paid").inputValue(), "", label);
        await page.getByText(/付款待核对/).waitFor();
        assert.doesNotMatch(
          await page.locator(".scanReceipt").innerText(),
          /退款|未结算/,
        );
        if (process.env.SCREENSHOTS && label === "消费金额") {
          await page.waitForTimeout(400);
          await page.screenshot({
            path: process.env.SCREENSHOTS + "/" + width + "-conflict.png",
          });
        }
        await click("记一笔");
        await page
          .getByText(/请填写非负金额/)
          .first()
          .waitFor();
        await page.reload();
        await reveal(page);
        await click("账本");
        await page.locator(".journal").waitFor();
        assert.deepEqual(await prices(), []);
        assert.equal(await page.locator(".entry").count(), 0);
        await page.evaluate(() =>
          sessionStorage.removeItem("coldAcknowledged"),
        );
        await page.reload();
        await reveal(page);
      }
      await replace(0, ["-¥17.80"], "订单金额");
      assert.equal(await field("paid").inputValue(), "17.80");
      await field("name").fill("手填午餐");
      await replace(1, ["-¥17.80"], "支付金额");
      await page.getByText(/请确认实付金额/).waitFor();
      assert.equal(await field("paid").inputValue(), "");
      await replace(2, []);
      await page.getByText(/请确认实付金额/).waitFor();
      assert.equal(await field("paid").inputValue(), "");
      assert.equal(await field("name").inputValue(), "手填午餐");
      await click("记一笔");
      await page
        .getByText(/请填写非负金额/)
        .first()
        .waitFor();
      await field("paid").fill("17.80");
      await replace(3, ["-¥19.00"]);
      await page.getByText(/本地离线 · 付款记录/).waitFor();
      assert.equal(await field("paid").inputValue(), "17.80");
      await click("记一笔");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await page.reload();
      await reveal(page);
      await click("账本");
      await click("选择月份");
      await click("2026-02");
      const entry = page.locator(".entry");
      await entry.first().waitFor();
      assert.equal(await entry.count(), 1);
      assert.match(await entry.innerText(), /手填午餐/);
      assert.match(await entry.innerText(), /17[.]80/);
      assert.deepEqual(errors, []);
      assert.deepEqual(await prices(), [1780]);
      console.log(
        width,
        "two cold conflicts blocked, zero writes, subtotal and single manual debit passed",
      );
      await page.close();
      continue;
    }

    if (swap === "uncategorized") {
      await page.waitForFunction(() => window.jobs?.length === 1);
      await page.evaluate(() =>
        window.jobs[0](false, 1, [
          "账单详情",
          "当前状态 支付成功",
          "实付 ¥25",
          "付款时间 2026-02-03 12:15",
        ]),
      );
      await field("time").waitFor();
      const receipt = page.locator(".scanReceipt");
      assert.doesNotMatch(await receipt.innerText(), /null|undefined/);
      assert.match(await receipt.innerText(), /请补充名称/);
      assert.equal(await field("paid").inputValue(), "25.00");
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(400);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/unknown-channel.png",
        });
      }
      await field("name").fill("合成午餐");
      assert.doesNotMatch(await receipt.innerText(), /请补充名称/);
      await click("记一笔");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await click("账本");
      await click("选择月份");
      await click("2026-02");
      assert.match(await page.locator(".entry").innerText(), /25\.00/);
      assert.deepEqual(errors, []);
      console.log("unknown channel and missing name passed");
      await page.close();
      continue;
    }
    if (refund) {
      async function bill(index, ...status) {
        if (index) {
          await page.evaluate((n) => window.sendImage("bill" + n), index);
          await click("用于当前草稿");
        }
        await page.waitForFunction((n) => window.jobs.length === n + 1, index);
        await page.evaluate(
          ({ index, status }) =>
            window.jobs[index](
              false,
              1,
              [
                "支付宝",
                "账单详情",
                ...status,
                "实付 ¥18.50",
                "商户全称",
                "示例咖啡店",
                "付款时间 2026-02-03 09:05",
              ],
              0.06,
            ),
          { index, status },
        );
        await page
          .getByText(index ? /请确认实付金额/ : /本地离线 · 支付宝/)
          .waitFor();
      }
      await bill(0, "支付成功");
      assert.equal(await field("paid").inputValue(), "18.50");
      await bill(1, ...refund);
      assert.equal(await field("paid").inputValue(), "");
      assert.equal(await field("name").inputValue(), "示例咖啡店");
      assert.equal(await field("date").inputValue(), "2026-02-03");
      if (process.env.SCREENSHOTS) {
        await page.waitForTimeout(400);
        await page.screenshot({
          path: process.env.SCREENSHOTS + "/" + width + "-refund-review.png",
        });
      }
      await click("记一笔");
      await page
        .getByText(/请填写非负金额/)
        .first()
        .waitFor();
      assert.equal(await page.locator(".entry").count(), 0);
      if (swap === "refund") {
        // A hidden editor can conceal a committed row. Check the live
        // ledger again in a fresh document with the same IndexedDB.
        await page.reload();
        await reveal(page);
        await click("账本");
        await page.locator(".journal").waitFor();
        assert.equal(await page.locator(".entry").count(), 0);
        assert.deepEqual(errors, []);
        console.log(
          refund.join(" / "),
          "blocked; zero ledger rows after reload",
        );
        await page.close();
        continue;
      }
      await field("paid").fill("7");
      await bill(2, "当前状态 已原路退回");
      assert.equal(await field("paid").inputValue(), "7");
      await click("记一笔");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await page.reload();
      await reveal(page);
      await click("账本");
      await click("选择月份");
      await click("2026-02");
      const entries = page.locator(".entry");
      await entries.first().waitFor();
      assert.equal(await entries.count(), 1);
      assert.match(await entries.first().innerText(), /7\.00/);
      assert.deepEqual(errors, []);
      console.log("refunded Alipay requires review");
      await page.close();
      continue;
    }
    if (["payment", "takeout", "detached", "compact"].includes(swap)) {
      if (width === 320)
        await page.addStyleTag({ content: "html{font-size:200%!important}" });
      await page.waitForFunction(() => window.jobs?.length === 1);
      const coffee = swap !== "takeout";
      await page.evaluate(
        ({ rows, pitch, gap }) => window.jobs[0](false, 1, rows, pitch, gap),
        {
          pitch: swap === "compact" ? 0.06 : 0.12,
          gap: swap === "detached" ? 0.06 : 0,
          rows: coffee
            ? [
                "微信支付",
                "账单详情",
                "当前状态 支付成功",
                "-18.50",
                "商户全称",
                "示例咖啡店",
                "付款时间：2026年2月3日 09:05:30",
              ]
            : [
                "美团外卖",
                "店铺：示例餐厅",
                "招牌牛肉面 ×1",
                "优惠 ¥5",
                "实付 ¥22.50",
                "下单时间",
                "2026-02-03 12:15",
              ],
        },
      );
      await field("time").waitFor();
      assert.equal(
        await field("paid").inputValue(),
        coffee ? "18.50" : "22.50",
      );
      assert.equal(
        await field("time").inputValue(),
        coffee ? "09:05" : "12:15",
      );
      if (swap === "detached") {
        assert.equal(await field("name").inputValue(), "");
        assert.equal(
          await page
            .locator('[aria-label="场景"] [aria-pressed=true]')
            .innerText(),
          "其他",
        );
        assert.deepEqual(errors, []);
        console.log("Detached text does not supply merchant or scene");
        await page.close();
        continue;
      }
      assert.equal(
        await page
          .getByRole("button", {
            name: coffee ? "咖啡奶茶" : "午餐",
            exact: true,
          })
          .getAttribute("aria-pressed"),
        "true",
      );
      if (coffee) assert.equal(await field("name").inputValue(), "示例咖啡店");
      for (const rail of ["记录类型", "场景"]) {
        const selected = page.locator(
          '[aria-label="' + rail + '"] [aria-pressed=true]',
        );
        await selected.waitFor();
        await page.waitForFunction((label) => {
          const btn = document.querySelector(
            '[aria-label="' + label + '"] [aria-pressed=true]',
          );
          const a = btn.getBoundingClientRect(),
            b = btn.parentElement.getBoundingClientRect();
          return a.left >= b.left - 1 && a.right <= b.right + 1;
        }, rail);
      }
      await click("记一笔");
      await page.locator(".sheet").waitFor({ state: "detached" });
      await click("账本");
      await click("选择月份");
      await click("2026-02");
      await page.locator(".entry").click();
      await page
        .locator(".detail")
        .getByText(coffee ? /09:05/ : /12:15/)
        .waitFor();
      assert.deepEqual(errors, []);
      console.log(swap, "synthetic OCR passed");
      await page.close();
      continue;
    }
    if (swap === "camera") {
      async function capture(accept) {
        await click("导入链接或图片");
        assert.equal(
          await page
            .locator(".actions input[type=file]:not([capture])")
            .count(),
          1,
        );
        await click("拍实物");
        await page.waitForFunction(() => !!window.finishCapture);
        await page.evaluate((ok) => {
          window.finishCapture(ok);
          delete window.finishCapture;
        }, accept);
        await page.locator(".actions").waitFor({ state: "detached" });
      }
      await page.waitForFunction(() => window.jobs?.length === 1);
      await page.evaluate(() => window.jobs[0](false, 1, []));
      await page.getByText(/没认清/).waitFor();
      await field("paid").fill("17");
      await capture(false);
      assert.equal(await field("paid").inputValue(), "17");
      assert.equal(await page.evaluate(() => window.jobs.length), 1);
      await capture(true);
      await page.waitForFunction(() => window.jobs.length === 2);
      await click("停止识别");
      await click("重试识图");
      await page.waitForFunction(() => window.jobs.length === 3);
      await page.evaluate(() => window.jobs[2](false, 1, []));
      await page.evaluate(() => window.jobs[1](true));
      await page.getByText(/已选照片/).waitFor();
      const image = page.locator(".preview img");
      await image.waitFor();
      const cover = await image.getAttribute("src");
      assert.equal(await field("name").inputValue(), "");
      await field("name").fill("合成书架");
      await capture(false);
      assert.equal(await image.getAttribute("src"), cover);
      assert.equal(await field("name").inputValue(), "合成书架");
      assert.equal(await field("paid").inputValue(), "17");
      await page.evaluate(() => {
        window.stale = false;
        new MutationObserver(() => {
          if (document.body.textContent.includes("已停止识别"))
            window.stale = true;
        }).observe(document.body, {
          subtree: true,
          characterData: true,
          childList: true,
        });
      });
      await click("关闭");
      await click("继续填写");
      await click("记好物 继续填写");
      await page.locator(".layer:not([inert]) .preview img").waitFor();
      assert.equal(await field("paid").inputValue(), "17");
      await click("保存");
      await page.locator(".card img").waitFor();
      await page.locator(".sheet").waitFor({ state: "detached" });
      assert.equal(await page.getByText(/草稿仅本次保留/).count(), 0);
      assert.equal(await page.evaluate(() => window.stale), false);
      await page.locator(".card").click();
      const screenshot = {
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: await page.screenshot(),
      };
      const picker = page.getByLabel("选择商品截图");
      await pickWhileLocked(page, picker, screenshot);
      await page.waitForFunction(() => window.jobs.length === 4);
      await click("停止");
      await picker.setInputFiles(screenshot);
      await page.waitForFunction(() => window.jobs.length === 5);
      await page.evaluate(() =>
        window.jobs[4](false, 1, ["京东", "合成商品", "到手价 ¥12.80"]),
      );
      await page.getByText(/截图识别 · 请核对价格/).waitFor();
      await page.evaluate(() => window.jobs[3](false));
      await click("采用现价");
      await page
        .locator(".priceTrend output")
        .filter({ hasText: "截图识别 · ¥12.80" })
        .waitFor();
      await click("更新现价");
      await page.getByLabel("现价 · 清空可移除").fill("");
      await click("保存现价");
      await page.getByRole("button", { name: "更新现价" }).waitFor();
      await page.reload();
      await reveal(page);
      await page.locator(".card").click();
      await page
        .locator(".priceTrend output")
        .filter({ hasText: "截图识别 · ¥12.80" })
        .waitFor();
      assert.equal(await page.locator(".valuePanel dd").innerText(), "—");
      await page.reload();
      await reveal(page);
      await click("新增记录");
      await click("记好物");
      await click("导入链接或图片");
      await pickWhileLocked(
        page,
        page.locator(".actions input[type=file]"),
        screenshot,
      );
      await page.waitForFunction(() => window.jobs.length === 1);
      await click("停止识别");
      await page.evaluate(() =>
        window.jobs[0](false, 1, ["京东", "旧商品", "实付款 ¥88"]),
      );
      assert.equal(await field("paid").inputValue(), "");
      assert.deepEqual(errors, []);
      console.log(
        "camera cancellation, confirmed unlabeled photo, hand edits and save passed",
      );
      await page.close();
      continue;
    }
    if (swap === "receipt") {
      await page.addStyleTag({ content: "html{font-size:200% !important}" });
      const button = (name) => page.getByRole("button", { name, exact: true });
      async function visible(locator, state) {
        await locator.waitFor();
        const box = await locator.evaluate((el) => {
          const { top, bottom, left, width, height } =
            el.getBoundingClientRect();
          const header = document
            .querySelector(".editorHeader")
            .getBoundingClientRect();
          return {
            top,
            bottom,
            below: top >= header.bottom,
            hit: el.contains(
              document.elementFromPoint(left + width / 2, top + height / 2),
            ),
          };
        });
        console.log(width, state, box);
        assert.ok(box.below && box.hit && box.bottom <= height);
        if (process.env.SCREENSHOTS)
          await page.screenshot({
            path: process.env.SCREENSHOTS + "/" + width + "-" + state + ".png",
          });
      }
      await page.waitForFunction(() => window.jobs?.length === 1);
      await page.evaluate(() =>
        window.jobs[0](false, 1, [
          "京东",
          "合成手机 vivo X200",
          "蓝色 ×1",
          "共1件",
          "实付款 ¥88",
        ]),
      );
      await page.locator(".preview img").waitFor();
      await page.evaluate(() => window.sendImage("pending"));
      const accept = button("用于当前草稿");
      await accept.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await accept.click();
      await visible(button("停止识别"), "pending");
      await click("停止识别");
      await visible(button("重试识图"), "stopped");
      await visible(page.getByText("未替换 · 已保留原草稿"), "retained");
      assert.equal(await field("paid").inputValue(), "88.00");
      await click("重试识图");
      await visible(button("停止识别"), "retry");
      await page.waitForFunction(() => window.jobs.length === 3);
      await page.evaluate(() => window.jobs[2](false, 2));
      await visible(page.getByText("检测到多件商品，请确认单品价格"), "review");
      assert.equal(await field("paid").inputValue(), "");
      await page.evaluate(() => window.sendImage("manual"));
      await accept.click();
      await page.waitForFunction(() => window.jobs.length === 4);
      await field("paid").fill("17");
      await field("paid").evaluate((el) =>
        el.scrollIntoView({ block: "center" }),
      );
      await page.evaluate(() => window.jobs[3](false, 2));
      await visible(page.getByText("检测到多件商品，请确认单品价格"), "typing");
      await visible(field("paid"), "active");
      assert.ok(
        await field("paid").evaluate((el) => el === document.activeElement),
      );
      assert.equal(await field("paid").inputValue(), "17");
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (swap) {
      const amount = field("paid"),
        cover = page.locator(".preview img");
      async function scan(n, title, ...parts) {
        if (n) {
          await page.evaluate((n) => window.sendImage("swap" + n), n);
          await click("用于当前草稿");
        }
        await page.waitForFunction((n) => window.jobs.length > n, n);
        await page.evaluate(
          ({ n, title, parts }) =>
            window.jobs[n](false, 1, ["京东", title, ...parts, "实付款 ¥88"]),
          { n, title, parts },
        );
        await page
          .getByText(/本地离线 · 订单|确认单品价格/)
          .first()
          .waitFor();
      }
      await scan(0, "合成餐具3件套", "蓝色 ×1", "共1件");
      assert.equal(await field("name").inputValue(), "合成餐具3件套");
      assert.equal(await amount.inputValue(), "88.00");
      await cover.waitFor();
      const original = await cover.getAttribute("src");
      await page.evaluate(() => window.sendImage("pending"));
      await click("用于当前草稿");
      await page.waitForFunction(() => window.jobs.length === 2);
      assert.equal(await amount.inputValue(), "88.00");
      assert.equal(await cover.getAttribute("src"), original);
      await click("停止识别");
      await page.evaluate(() => window.jobs[1](true));
      await page.waitForTimeout(100);
      assert.equal(await field("name").inputValue(), "合成餐具3件套");
      assert.equal(await amount.inputValue(), "88.00");
      assert.equal(await cover.getAttribute("src"), original);
      await scan(2, "合成耳机", "¥44 ×2");
      assert.equal(await amount.inputValue(), "");
      assert.equal(await cover.count(), 0);
      await scan(3, "合成耳机", "蓝色 ×1");
      await cover.waitFor();
      assert.equal(await amount.inputValue(), "88.00");
      await amount.fill("17");
      await click("微调裁剪");
      await click("放大");
      await click("用作封面");
      const manual = await cover.getAttribute("src");
      await scan(4, "合成耳机", "蓝色 ×2");
      assert.equal(await amount.inputValue(), "17");
      assert.equal(await cover.getAttribute("src"), manual);
      assert.deepEqual(errors, []);
      console.log("automatic and manual image replacement passed");
      await page.close();
      continue;
    }
    await field("paid").fill("17");
    await page.waitForFunction(() => window.jobs?.length === 1);
    await page.evaluate(() => window.jobs[0]());
    await page
      .getByText(/标题不完整/)
      .first()
      .waitFor();
    assert.equal(await field("paid").inputValue(), "17");
    await page.locator(".scanReceipt").scrollIntoViewIfNeeded();
    if (process.env.SCREENSHOTS)
      await page.screenshot({
        path: process.env.SCREENSHOTS + "/" + width + "-order.png",
      });
    await click("微调裁剪");
    await click("放大");
    await click("用作封面");
    await page.locator(".preview img").waitFor();
    await page.evaluate(() => window.sendImage("warm"));
    await click("用于当前草稿");
    await page.waitForFunction(() => window.jobs.length === 2);
    await click("停止识别");
    await click("重试识图");
    await page.waitForFunction(() => window.jobs.length === 3);
    await page.evaluate(() => window.jobs[2](true));
    await page.waitForFunction(
      () => document.querySelector("input[name=name]")?.value === "相机",
    );
    await page.evaluate(() => window.jobs[1]());
    assert.deepEqual(await page.evaluate(() => window.acks), ["cold", "warm"]);
    assert.equal(await field("name").inputValue(), "相机");
    assert.equal(await field("paid").inputValue(), "17");
    assert.equal(await page.locator(".receipts:visible").count(), 0);
    await page.evaluate(() =>
      ["A", "B", "C", "D", "overflow"].forEach(window.sendImage),
    );
    await page.waitForFunction(() => window.acks.length === 7);
    assert.deepEqual(await page.evaluate(() => window.acks.slice(2)), [
      "A",
      "B",
      "C",
      "D",
      "overflow",
    ]);
    await page
      .locator(".sheet")
      .getByText(/部分图片未接收/)
      .waitFor();
    await click("知道了");
    for (const n of [10, 19, 20, 1]) {
      await click("用于当前草稿");
      await page.waitForFunction(() => window.jobs.length > 3);
      await page.evaluate((n) => window.jobs.pop()(false, n), n);
      if (n !== 1)
        await page.getByText("检测到多件商品，请确认单品价格").waitFor();
      else
        await page
          .getByText(/标题不完整/)
          .first()
          .waitFor();
      assert.equal(await field("paid").inputValue(), "17");
    }
    assert.equal(await page.getByText("用于当前草稿").count(), 0);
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
    assert.deepEqual(errors, []);
    console.log(
      width,
      "cold/warm, manual, cancellation, retry, simulated update passed",
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
