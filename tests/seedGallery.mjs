import { reveal } from "./reveal.mjs";
export async function seedGallery(page, size = 6, hero = false) {
  await page.evaluate(
    async ([size, hero]) => {
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("WorthIt");
        r.onsuccess = () => resolve(r.result);
      });
      // A decoded landscape cover and missing covers share the same slot.
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#233258";
      ctx.fillRect(0, 0, 400, 240);
      ctx.strokeStyle = "#bed4ff";
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.arc(200, 123, 78, Math.PI, 2 * Math.PI);
      ctx.stroke();
      ctx.fillStyle = "#99b5ff";
      for (const x of [113, 247]) {
        ctx.beginPath();
        ctx.roundRect(x, 114, 40, 80, 16);
        ctx.fill();
      }
      const tx = db.transaction("items", "readwrite");
      for (const [i, name] of [
        "极简相机",
        "满载全字段耳机",
        "无图通勤包",
        "退役键盘",
        "手表",
        "台灯",
        ...Array.from({ length: size - 6 }, (_, i) => "样品 " + i),
      ].entries()) {
        tx.objectStore("items").put({
          currency: hero && i === 25 ? "USD" : "CNY",
          baseCurrency: "CNY",
          fxRateToBase: hero && i === 25 ? "7.2" : "1",
          id: String(i),
          name:
            hero && i === 22
              ? "满载全字段耳机".repeat(3) + "蓝"
              : hero && i === 24
                ? "超长物品名称".repeat(13)
                : name,
          categoryId: i ? "home" : "digital",
          purchasePrice:
            hero && (i === 20 || i === 23)
              ? 12345678
              : i === 4
                ? 800
                : i === 5
                  ? 0
                  : 400,
          purchaseDate: new Date(
            Date.now() + (hero && i === 14 ? 86400000 : 0),
          ).toLocaleDateString("sv-SE"),
          channel: "官网",
          ...(i === 3
            ? { retiredDate: new Date().toLocaleDateString("sv-SE") }
            : {}),
          status: i === 3 ? "retired" : i === 4 ? "sold" : "active",
          ...(i === 4
            ? {
                soldDate: new Date().toLocaleDateString("sv-SE"),
                resalePrice: 1000,
              }
            : {}),
          itemKind: "durable",
          isReceivedGift: i === 5,
          ...(i === 5 ? { giftFrom: "家人" } : {}),
          ownerId: i === 1 ? "partner" : "self",
          tags: [],
          ...(hero && i === 25
            ? { note: "合成外币物品的滚动测试。".repeat(12) }
            : {}),
          createdAt: 1,
          updatedAt: 1,
          ...(i === 1 || (hero && i === 22)
            ? {
                imageDataUrl: canvas.toDataURL(),
                currentPrice: 116000,
                tags: i === 1 ? ["一", "二", "三", "四", "五"] : [],
                note: "备注示例",
                sourceUrl: "https://example.invalid/",
              }
            : {}),
        });
      }
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
    },
    [size, hero],
  );
  await page.reload();
  await reveal(page);
  await page.locator(".card").nth(5).waitFor();
}
