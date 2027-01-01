import {
  Headphones,
  Utensils,
  WalletCards,
  Droplets,
  ArrowRightLeft,
  House,
  Crown,
  CalendarPlus,
  TrendingUp,
  ScanLine,
  type LucideIcon,
} from "lucide-react";
import type { Kind } from "./Quick";

type Button = { label: string; icon: LucideIcon; hint?: string };
export type Extension = Button & { open: () => void };
export type Entry = Button &
  (
    | { type: "quick" }
    | { type: "pool" }
    | { type: "item"; kind: Kind }
    | { type: "plan"; seed: "房租" | "会员" | "" }
    | { type: "position"; mode: "手动填写" | "持仓截图识别" }
    | { type: "extension"; open: () => void }
  );
export function createGroups(extra?: Extension) {
  const groups: {
    layout: "tiles" | "plans" | "rows";
    title?: string;
    entries: Entry[];
  }[] = [
    {
      layout: "tiles",
      entries: [
        {
          type: "quick",
          label: "极速记一笔",
          icon: Utensils,
          hint: "午餐、交通 · 长按 ＋",
        },
        {
          type: "item",
          kind: "durable",
          label: "记好物",
          icon: Headphones,
          hint: "耳机、相机 · 加图看日均",
        },
        {
          type: "item",
          kind: "consumable",
          label: "消耗品",
          icon: Droplets,
          hint: "洗发水 · 记用完",
        },
        {
          type: "pool",
          label: "储值额度池",
          icon: WalletCards,
          hint: "预付、续充 · 看余额",
        },
        {
          type: "item",
          kind: "instant",
          label: "日常收支",
          icon: ArrowRightLeft,
          hint: "单次支出、入账、投资损益与非消费",
        },
      ],
    },
    {
      layout: "plans",
      title: "新建周期计划",
      entries: [
        { type: "plan", seed: "房租", label: "房租", icon: House },
        { type: "plan", seed: "会员", label: "会员", icon: Crown },
        { type: "plan", seed: "", label: "自定义", icon: CalendarPlus },
      ],
    },
    {
      layout: "rows",
      title: "投资与账户",
      entries: [
        {
          type: "position",
          mode: "手动填写",
          label: "添加持仓",
          hint: "手动填写",
          icon: TrendingUp,
        },
        {
          type: "position",
          mode: "持仓截图识别",
          label: "持仓截图识别",
          icon: ScanLine,
        },
        ...(extra ? [{ type: "extension" as const, ...extra }] : []),
      ],
    },
  ];
  return groups;
}
// Imported item IDs are arbitrary strings. Never use a raw ID as a draft key.
export type DraftKey = `new:${Kind}` | `edit:${string}`;
export const newDraftKey = (kind: Kind): DraftKey => `new:${kind}`;
export const editDraftKey = (id: string): DraftKey => `edit:${id}`;
