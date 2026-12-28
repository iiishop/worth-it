import { Capacitor, registerPlugin } from "@capacitor/core";
import { library } from "../data/library";
import type { AppSettings, ItemRecord } from "../domain/model";

const documents = registerPlugin<{
  save(options: { name: string; json: string }): Promise<{ saved: boolean }>;
}>("BackupFile");

export async function prepareBackup(
  db: typeof library,
  ask: (message: string) => boolean,
) {
  const masked = await db.exportBackup();
  const redacted = JSON.parse(masked).engine.redacted;
  if (!redacted && !(await db.cardArt.count())) return masked;
  const excluded = redacted
    ? "薪资、奖金、相关流水、净资产快照、卡包及账户关联"
    : "自定义卡面图片";
  if (ask("导出脱敏备份？将排除" + excluded + "。取消可选择完整备份。"))
    return masked;
  const plan = await db.prepareFullBackup();
  const list = plan.images
    .map(({ name, accountId }) => name + " (" + accountId + ")")
    .join("\n");
  if (!ask(plan.warning + "\n" + list)) return null;
  return plan.export(true);
}
export async function saveFile() {
  const json = await prepareBackup(library, (message) =>
    window.confirm(message),
  );
  if (!json) return "已取消保存";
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
    accounts = [],
    cardArt = [],
  }: {
    accounts?: unknown[];
    cardArt?: unknown[];
    items: ItemRecord[];
    settings: AppSettings;
    version: number;
  } = JSON.parse(json);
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
      (accounts.length
        ? "将替换卡包 · 账户 " +
          accounts.length +
          " · 卡面 " +
          cardArt.length +
          " · "
        : "恢复将清空本机卡包 · ") +
      (meta.containsSalary
        ? "含明文薪资 · "
        : meta.redacted
          ? "已脱敏，恢复会清除本机薪资与快照 · "
          : "") +
      "好物 " +
      items.filter((i) => !i.itemKind || i.itemKind === "durable").length +
      " · 消耗 " +
      items.filter((i) => i.itemKind === "consumable").length +
      " · 即时消费 " +
      items.filter((i) => i.itemKind === "instant").length +
      " · 周期计划 " +
      meta.chargeCount +
      (meta.poolCount ? " · 储值池 " + meta.poolCount : "") +
      " · 流水 " +
      meta.cashFlowCount +
      (meta.holdingCount ? " · 持仓 " + meta.holdingCount : ""),
    photos: photoCount(items),
  };
}
export function photoCount(items: ItemRecord[]) {
  return items.filter((i) => i.imageDataUrl?.startsWith("data:")).length;
}
