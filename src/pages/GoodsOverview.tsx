import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { Money } from "../components/Parts";

type Props = {
  daily?: number;
  investment?: number;
  count: number;
  future: number;
  filtered: boolean;
  owner?: string;
  added: { count: number; daily: number };
  masked: boolean;
  toggle: () => void;
  showAdded: () => void;
};

export function GoodsOverview({
  daily,
  investment,
  count,
  future,
  filtered,
  owner,
  added,
  masked,
  toggle,
  showAdded,
}: Props) {
  const share = daily ? Math.round((100 * added.daily) / daily) : null;
  return (
    <section className="overview" aria-live="polite">
      <div className="between">
        <button
          onClick={toggle}
          aria-label={masked ? "显示好物金额" : "隐藏好物金额"}
        >
          {owner ? owner + " · 归属日均" : "今日好物日均"}
          {masked ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
        <small>
          {count} 件 · {filtered ? "筛选投入" : "投入"}{" "}
          {masked ? "••••" : <Money value={investment} />}
          {future > 0 && " · " + future + " 件待生效"}
        </small>
      </div>
      {masked ? (
        <strong className="money">
          ••••<small>/天</small>
        </strong>
      ) : (
        <Money value={daily} daily />
      )}
      <button
        className="addedToday"
        disabled={!added.count}
        onClick={showAdded}
      >
        今天新添 {added.count} 件，占日均{" "}
        {masked ? "••••" : <Money value={added.daily} />}
        {!!added.count && <ChevronRight size={16} />}
      </button>
      {share !== null && (
        <div
          className="goodsShare"
          role="img"
          aria-label={`新添占比 ${share}%，其余 ${100 - share}%`}
        >
          <span>
            <i style={{ width: share + "%" }} />
          </span>
          <b>{share}%</b>
          {100 - share}%
        </div>
      )}
    </section>
  );
}
