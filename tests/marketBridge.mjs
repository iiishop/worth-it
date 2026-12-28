import { runnerImport } from "vite";
const {
  module: { lastClose },
} = await runnerImport("./src/services/eodQuotes.ts");
export const close = lastClose("CN_A", new Date());
const usClose = lastClose("US", new Date());
export const preceding = (date) =>
  lastClose("CN_A", new Date(date + "T00:00Z"));
export async function installMarketBridge(page) {
  await page.addInitScript(
    ({ close, usClose }) => {
      window.androidBridge = {};
      window.requests = 0;
      window.keys = [];
      window.pending = [];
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
            "recognizeText",
            "notification",
            "impact",
            "getInstalledVersion",
            "get",
            "apply",
            "protect",
            "masked",
          ].map((name) => ({
            name,
            rtype: name === "addListener" ? "callback" : "promise",
          })),
        })),
        nativeCallback() {
          return "1";
        },
        async nativePromise(plugin, method, opts) {
          if (plugin === "ScreenPrivacy") return;
          if (method === "apply") return { light: opts.mode === "light" };
          if (method === "getInstalledVersion")
            return { versionName: "1.3.0", versionCode: 4 };
          if (method === "recognizeText")
            return {
              lines: (
                window.holdingLines ?? [
                  "资金账号 12345678",
                  "证券代码证券名称 持仓数量 咸本价 最新价",
                  "600002 合成乙 100 10.00 11.00",
                  "600003 合成丙 10 -- 8.00",
                ]
              ).map((text, i) => ({
                text,
                box: { x: 0, y: 40 * i, width: 300, height: 20 },
              })),
            };
          if (method === "get" && opts.url.includes("gtimg.cn")) {
            window.requests++;
            const key = opts.url.split("param=")[1].split(",")[0];
            const info = [];
            window.keys.push(key);
            if (key === "usSYNT")
              await new Promise((resolve) => window.pending.push(resolve));
            if (window.offline) throw Error("offline");
            const us = key.startsWith("us");
            info[2] = us ? "SYNT.OQ" : key.slice(2);
            info[35] = "USD";
            info[82] = "CNY";
            return {
              status: 200,
              url: opts.url,
              headers: {},
              data: JSON.stringify({
                code: 0,
                data: {
                  [key]: {
                    qt: { [key]: info },
                    day: [
                      [us ? usClose : (window.tradeDate ?? close), "", "11"],
                    ],
                  },
                },
              }),
            };
          }
          return {};
        },
      };
    },
    { close, usClose },
  );
}
