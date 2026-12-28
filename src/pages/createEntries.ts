import {
  Box,
  WalletCards,
  Droplets,
  ArrowRightLeft,
  House,
  Crown,
  CalendarPlus,
  PenLine,
  ScanLine,
  type LucideIcon,
} from "lucide-react";
import type { Kind } from "./Quick";

type Button = { label: string; icon: LucideIcon };
export type Extension = Button & { open: () => void };
export type Entry = Button &
  (
    | { type: "pool" }
    | { type: "item"; kind: Kind }
    | { type: "plan"; seed: "房租" | "会员" | "" }
    | { type: "position"; mode: "手动填写" | "持仓截图识别" }
    | { type: "extension"; open: () => void }
  );
export function createGroups(extra?: Extension) {
  const groups: { title: string; entries: Entry[] }[] = [
    {
      title: "日常记录",
      entries: [
        { type: "item", kind: "durable", label: "记好物", icon: Box },
        { type: "item", kind: "consumable", label: "消耗品", icon: Droplets },
        { type: "pool", label: "储值额度池", icon: WalletCards },
        {
          type: "item",
          kind: "instant",
          label: "日常收支",
          icon: ArrowRightLeft,
        },
      ],
    },
    {
      title: "周期扣费",
      entries: [
        { type: "plan", seed: "房租", label: "房租", icon: House },
        { type: "plan", seed: "会员", label: "会员", icon: Crown },
        { type: "plan", seed: "", label: "自定义", icon: CalendarPlus },
      ],
    },
    {
      title: "投资持仓",
      entries: [
        {
          type: "position",
          mode: "手动填写",
          label: "手动填写",
          icon: PenLine,
        },
        {
          type: "position",
          mode: "持仓截图识别",
          label: "持仓截图识别",
          icon: ScanLine,
        },
      ],
    },
  ];
  if (extra)
    groups.push({ title: "账户", entries: [{ type: "extension", ...extra }] });
  return groups;
}
// Imported item IDs are arbitrary strings. Never use a raw ID as a draft key.
export type DraftKey = `new:${Kind}` | `edit:${string}`;
export const newDraftKey = (kind: Kind): DraftKey => `new:${kind}`;
export const editDraftKey = (id: string): DraftKey => `edit:${id}`;
