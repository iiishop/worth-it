import { Capacitor, registerPlugin } from "@capacitor/core";
import { library } from "../data/library";
import type { AppSettings, ItemRecord } from "../domain/model";

const documents = registerPlugin<{
  save(options: { name: string; json: string }): Promise<{ saved: boolean }>;
}>("BackupFile");

export async function saveFile() {
  const json = await library.exportBackup();
  const stamp = JSON.parse(json).exportedAt.replace(/[-:]|\.\d+/g, "");
  const name = "WorthIt-" + stamp + ".json";
  if (Capacitor.getPlatform() === "android") {
    return (await documents.save({ name, json })).saved
      ? "备份已保存"
      : "已取消保存";
  }
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return "备份已生成";
}

export function describeFile(name: string, json: string) {
  const meta = library.previewBackup(json);
  const {
    items,
    settings,
    version,
  }: { items: ItemRecord[]; settings: AppSettings; version: number } =
    JSON.parse(json);
  const match = /^WorthIt-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z\.json$/.exec(
    name,
  );
  const stamp =
    meta.exportedAt ??
    (match &&
      match.slice(1, 4).join("-") + "T" + match.slice(4).join(":") + "Z");
  const date = stamp && new Date(stamp);
  const time =
    date &&
    Number.isFinite(+date) &&
    (meta.exportedAt || date.toISOString().replace(".000", "") === stamp)
      ? date.toLocaleString() + (meta.exportedAt ? "" : "（来自文件名）")
      : "导出时间未提供";
  return {
    ...meta,
    name,
    json,
    time,
    version,
    settings,
    kinds:
      "好物 " +
      items.filter((i) => !i.itemKind || i.itemKind === "durable").length +
      " · 消耗 " +
      items.filter((i) => i.itemKind === "consumable").length +
      " · 账本 " +
      items.filter((i) => i.itemKind === "instant").length,
    photos: photoCount(items),
  };
}
export function photoCount(items: ItemRecord[]) {
  return items.filter((i) => i.imageDataUrl?.startsWith("data:")).length;
}
