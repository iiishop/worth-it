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
      localStorage.setItem(
        "worthit.vision.v1",
        JSON.stringify({
          baseUrl: "https://example.org/v1",
          model: "test",
          apiKey: "synthetic",
        }),
      );
      window.androidBridge = {};
      window.requests = 0;
      window.keys = [];
      window.pending = [];
      window.Capacitor = {
        PluginHeaders: [
          "App",
          "OrderScreenshot",
          "VisionHttp",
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
            "request",
            "notification",
            "impact",
            "getInstalledVersion",
            "get",
            "apply",
          ].map((name) => ({
            name,
            rtype: name === "addListener" ? "callback" : "promise",
          })),
        })),
        nativeCallback() {
          return "1";
        },
        async nativePromise(plugin, method, opts) {
          if (method === "apply") return { light: opts.mode === "light" };
          if (method === "getInstalledVersion")
            return { versionName: "1.3.0", versionCode: 4 };
          if (method === "request") {
            const holdings = window.incomplete
              ? [
                  { market: "CN_A", symbol: "600002", name: "合成甲" },
                  { market: "CN_A", symbol: "600003", name: "合成乙" },
                ]
              : [
                  {
                    market: "CN_A",
                    symbol: "600002",
                    name: "合成乙",
                    shares: "100",
                    avgCost: "10.00",
                  },
                  {
                    market: "CN_A",
                    symbol: "600003",
                    name: "合成丙",
                    shares: "10",
                  },
                ];
            return {
              status: 200,
              body: JSON.stringify({
                choices: [
                  { message: { content: JSON.stringify({ holdings }) } },
                ],
              }),
            };
          }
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
