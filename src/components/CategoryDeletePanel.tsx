import { Fragment } from "react";
import { categoryStyle } from "./Parts";
import type { CategoryRemovalImpact } from "../data/categoryRemoval";

type Props = {
  impact: CategoryRemovalImpact;
  busy?: boolean;
  confirm: () => void;
};

function clipName(name: string, max = 12) {
  const chars = Array.from(name.trim());
  return chars.length > max
    ? chars.slice(0, max).join("") + "…"
    : chars.join("");
}

export function formatImpactGroup(
  count: number,
  unit: string,
  names: readonly string[] = [],
) {
  const head = `${count} ${unit}`;
  const visible = names.map((name) => clipName(name)).filter(Boolean);
  if (!visible.length) return head;
  if (visible.length <= 2) return `${head} · ${visible.join("、")}`;
  return `${head} · ${visible.slice(0, 2).join("、")} 等`;
}

export function CategoryDeletePanel({ impact, busy = false, confirm }: Props) {
  const {
    category,
    itemCount,
    chargeCount,
    poolCount,
    itemNames,
    chargeNames,
    poolNames,
    totalCount,
  } = impact;
  const [Icon, color] = categoryStyle(category);
  const hasFinance = chargeCount > 0 || poolCount > 0;
  const rows = [
    itemCount > 0 && {
      label: "物品",
      value: formatImpactGroup(itemCount, "件", itemNames),
    },
    chargeCount > 0 && {
      label: "周期计划",
      value: formatImpactGroup(chargeCount, "个", chargeNames),
    },
    poolCount > 0 && {
      label: "储值池",
      value: formatImpactGroup(poolCount, "个", poolNames),
    },
  ].filter((row): row is { label: string; value: string } => Boolean(row));

  return (
    <>
      <div className="row">
        <Icon aria-hidden color={color} size={22} />
        <strong>{category.name}</strong>
      </div>
      {totalCount === 0 ? (
        <p>
          当前无关联的物品、周期计划或储值池，确认后将直接删除「{category.name}
          」。
        </p>
      ) : (
        <>
          <p>
            确认后将删除「{category.name}」，以下记录将移到「其他」，
            {hasFinance
              ? "原记录金额、余额、日期、图片及关联关系都会保留，不新增扣款。"
              : "物品、金额、日期和照片都会保留。"}
          </p>
          <dl aria-label="受影响记录">
            {rows.map((row) => (
              <Fragment key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </Fragment>
            ))}
          </dl>
        </>
      )}
      <button
        type="button"
        className="danger"
        disabled={busy}
        onClick={confirm}
      >
        {totalCount > 0 ? "移入其他并删除" : "删除分类"}
      </button>
    </>
  );
}
