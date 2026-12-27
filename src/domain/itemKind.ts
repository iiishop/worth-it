import type { ItemRecord } from "./model";

export function recommendItemKind(input: {
  name?: string | null;
  tags?: readonly string[];
  categoryId?: string | null;
  channel?: string | null;
  storeName?: string | null;
}): ItemRecord["itemKind"] {
  if (/微信支付|支付宝|美团外卖|饿了么/.test(input.channel ?? ""))
    return "instant";
  const text = [
    input.name,
    ...(input.tags ?? []),
    input.categoryId,
    input.storeName,
  ]
    .join(" ")
    .normalize("NFKC");
  if (/相机|充电头|充电器|外套|咖啡机|咖啡杯|耳机|键盘|电脑/.test(text))
    return "durable";
  if (/外卖|餐饮|早餐|午餐|晚餐|咖啡|打车|交通|地铁|出行|电影|娱乐/.test(text))
    return "instant";
  if (
    input.categoryId === "daily" ||
    /牛奶|抽纸|纸巾|卷纸|零食|洗护|洗发|沐浴|洗面|牙膏|护肤|面膜|洗衣|消耗品/.test(
      text,
    )
  )
    return "consumable";
  return "durable";
}
