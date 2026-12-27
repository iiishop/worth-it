import { useContext, useEffect, useMemo, useState } from "react";
import { Gift, Heart, User, Users } from "lucide-react";
import { Choice, Display, Money } from "../components/Parts";
import {
  normalizeTags,
  type ItemRecord,
  type OwnerRecord,
} from "../domain/model";
import { computeItemValuation } from "../domain/valuation";
import { learnedCategory } from "../data/categoryStats";
import { categoryForName } from "../services/orderScreenshotParser";
import { library } from "../data/library";
import { pulse } from "../services/haptics";
import { recommendTags } from "../services/tagRecommender";
import type { Draft } from "./workflow";

const icons = { gift: Gift, user: User, heart: Heart, users: Users };
export function Owner({ row }: { row: OwnerRecord }) {
  const Icon = Object.hasOwn(icons, row.icon)
    ? icons[row.icon as keyof typeof icons]
    : Gift;
  return (
    <span
      className="row"
      style={{
        color:
          row.colorToken === "rose"
            ? "var(--rose)"
            : row.colorToken === "blue"
              ? "var(--accent)"
              : row.colorToken === "ice"
                ? "var(--value)"
                : undefined,
      }}
    >
      <Icon size={16} />
      {row.name}
    </span>
  );
}
export function OwnerChoice({
  value,
  select,
  all = false,
}: {
  value: string;
  select: (id: string) => void;
  all?: boolean;
}) {
  const { owners } = useContext(Display);
  const options: [string, React.ReactNode][] = owners.map((o) => [
    o.id,
    <Owner row={o} />,
  ]);
  if (all) options.unshift(["", "全部"]);
  return (
    <Choice
      label={all ? "归属视角" : "归属"}
      options={options}
      value={value}
      select={select}
    />
  );
}
export function Labels({
  item,
  today,
  detail = false,
}: {
  item: ItemRecord;
  today: string;
  detail?: boolean;
}) {
  const owner = useContext(Display).owners.find((o) => o.id === item.ownerId);
  const v = computeItemValuation(item, today, useContext(Display).rates);
  return (
    <>
      {item.isReceivedGift && (
        <small className="gift">
          <Gift size={15} />
          {item.giftFrom ? item.giftFrom + "送的" : "收到的礼物"}
        </small>
      )}
      {owner && (detail || owner.id !== "self") && (
        <small className="owner">
          <Owner row={owner} />
        </small>
      )}
      {v && detail && (
        <small className="value">
          {v.retentionRate === null
            ? "保值 — · 差额 "
            : v.priceDeltaCents > 0
              ? "买值了 · 省 "
              : v.priceDeltaCents === 0
                ? "持平 "
                : "折旧 "}
          <Money value={Math.abs(v.priceDeltaCents)} />{" "}
          {v.retentionRate !== null &&
            " · 保值 " + Number(v.retentionRate.toFixed(1)) + "%"}
          {detail && item.status === "active" && (
            <span className="depreciation">
              估算折旧 <Money value={v.depreciationCostCents} />
            </span>
          )}
        </small>
      )}
      {!detail && !!item.tags.length && (
        <span className="tagLine">
          {item.tags.slice(0, detail ? undefined : 2).map((t) => (
            <small key={t}>#{t}</small>
          ))}
          {!detail && item.tags.length > 2 && (
            <small>+{item.tags.length - 2}</small>
          )}
        </span>
      )}
    </>
  );
}
export function useRecommendations(d: Draft) {
  const input = useMemo(
    () => ({
      name: d.name,
      note: d.note,
      ownerId: d.ownerId,
      categoryId: d.category,
      channel: d.channel,
      skuSpec: d.scan?.skuSpec,
      storeName: d.scan?.storeName,
      imageLabels: d.scan?.imageLabels,
      modelHints: d.scan?.modelHints,
    }),
    [d.name, d.note, d.ownerId, d.category, d.channel, d.scan],
  );
  const [history, save] = useState<{
    input: typeof input;
    stats: Map<string, number>;
    category?: string;
  }>();
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () =>
        Promise.all([
          library.historyStats(input),
          learnedCategory(library.categoryAffinity, input),
        ]).then(
          ([stats, category]) => {
            if (alive) save({ input, stats, category });
          },
          () => {},
        ),
      100,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [input]);
  const rec = useMemo(
    () =>
      recommendTags(
        input,
        history?.input === input ? history.stats : undefined,
      ).slice(0, 6),
    [input, history],
  );
  const auto =
    !d.base && !d.manual.has("tags")
      ? d.scan?.suggestedTags?.length
        ? d.scan.suggestedTags
        : rec
            .filter((r) => r.autoSelectRecommended)
            .slice(0, 2)
            .map((r) => r.tag)
      : [];
  return {
    category:
      !d.base &&
      !d.manual.has("category") &&
      d.initial.category === "other" &&
      d.name.trim()
        ? ((history?.input === input ? history.category : undefined) ??
          categoryForName(d.name) ??
          d.scan?.fields.category)
        : undefined,
    tags: auto.length ? auto : d.tags,
    auto: auto.length,
    suggestions: rec.map((r) => r.tag),
  };
}
export function Tags({
  tags,
  change,
  auto = 0,
  suggestions = [],
}: {
  tags: string[];
  change: (tags: string[]) => void;
  auto?: number;
  suggestions?: string[];
}) {
  const [value, type] = useState(""),
    [error, fail] = useState("");
  function add(tag: string) {
    const [clean] = normalizeTags([tag]);
    if (!clean || tags.includes(clean) || tags.length >= 10) {
      fail(
        !clean
          ? "请填写标签"
          : tags.includes(clean)
            ? "已选此标签"
            : "最多 10 个标签",
      );
      return;
    }
    change([...tags, clean]);
    pulse();
    fail("");
    type("");
  }
  const candidates = suggestions.filter((t) => !tags.includes(t));
  return (
    <div>
      <b>标签 · 已选 {tags.length}/10</b>
      <div className="row wrap">
        {tags.map((t) => (
          <button
            className="tag"
            key={t}
            onClick={() => {
              change(tags.filter((v) => v !== t));
              pulse();
              fail("");
            }}
          >
            {t} ×
          </button>
        ))}
      </div>
      {auto > 0 && <small>已自动选 {auto} 个，可点按移除</small>}
      <div className="row tagInput">
        <input
          aria-label="自定义标签"
          placeholder="自定义标签"
          value={value}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add(value);
            }
          }}
        />
        <button className="soft" onClick={() => add(value)}>
          添加
        </button>
      </div>
      {error && <em>{error}</em>}
      {!!candidates.length && (
        <div className="row wrap">
          <small>本机推荐</small>
          {candidates.map((t) => (
            <button key={t} onClick={() => add(t)}>
              ＋{t}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
