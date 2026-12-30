import { useMemo, type ReactNode } from "react";
import { StartupCard, type StartupReference } from "../components/StartupCard";
import { saleId } from "../domain/cashflow";
import { currentDue, periodKey } from "../domain/recurring";
import type { Snapshot } from "./Home";
import { StartupChanges } from "../components/StartupChanges";
import { startupComparison } from "../domain/startupComparison";
import { startupSnapshot, type StartupResult } from "./startup";

export type StartupRoutes = {
  item: (id: string, scope: string) => void;
  flow: (id: string) => void;
  pool: (id: string) => void;
  charge: (id: string) => void;
};

function indexRecords(data: Snapshot, today: string) {
  const items = new Map(data.items.map((i) => [i.id, i]));
  const sales = new Map(data.items.map((i) => [saleId(i.id), i]));
  const pools = new Map(data.pools?.map((p) => [p.id, p]));
  const flows = new Map(data.flows.map((f) => [f.id, f]));
  const plans = new Map(data.charges.map((r) => [r.id, r]));
  const periods = new Map(data.postings.map((p) => [p.periodKey, p.sourceId]));
  const quotes = new Map(
    data.postings.flatMap((p) =>
      p.kind === "charge" && p.fx ? [[p.periodKey, p.fx.date] as const] : [],
    ),
  );
  for (const r of data.charges) {
    const date = currentDue(r, today);
    if (date) periods.set(periodKey("charge", r.id, date), r.id);
  }
  function original(id: string) {
    const row = items.get(id);
    if (row)
      return {
        route: "item" as const,
        id,
        label:
          row.name +
          " · " +
          row.purchaseDate +
          (row.status === "finished" ? " 至 " + row.finishedDate : ""),
      };
  }
  function payment(id: string) {
    const f = flows.get(id);
    if (!f) return;
    const plan = f.periodKey && plans.get(periods.get(f.periodKey) ?? "");
    const quote = f.periodKey && quotes.get(f.periodKey);
    return {
      route: "flow" as const,
      id,
      label:
        (plan ? plan.name : f.note || "原流水") +
        " · " +
        f.date +
        (f.direction === "living"
          ? " · 本人承担 " + f.shareBps / 100 + "%"
          : "") +
        (quote && f.baseCurrency !== f.currency ? " · 汇率日 " + quote : ""),
    };
  }
  function pool(id: string) {
    const p = pools.get(id);
    if (p) return { route: "pool" as const, id, label: p.name };
  }
  return (ref: StartupReference) => {
    if ("sampleId" in ref) return original(ref.sampleId);
    if ("refundId" in ref) return payment(ref.refundId);
    if ("source" in ref) {
      const s = ref.source;
      if ("itemId" in s) return original(s.itemId);
      if ("openingBasis" in s && s.openingBasis === "pool")
        return pool(s.id.slice("pool:".length));
      return "periodKey" in s ? payment(s.id) : original(s.id);
    }
    const { id, reason } = ref.gap;
    if (reason === "review_pool" || reason === "pending_pool") return pool(id);
    if (ref.kind === "fixed") {
      const plan = plans.get(periods.get(id) ?? "");
      return plan
        ? { route: "charge" as const, id: plan.id, label: plan.name }
        : payment(id);
    }
    const sale = sales.get(id);
    if (sale && sale.status === "sold" && !reason.startsWith("unlinked"))
      return original(sale.id);
    return original(id) ?? payment(id);
  };
}

export function StartupLedger({
  data,
  summary,
  routes,
  onSalary,
  showComparison,
  paymentLinks,
}: {
  data: Snapshot;
  summary: StartupResult;
  routes: StartupRoutes;
  onSalary?: () => void;
  showComparison?: boolean;
  paymentLinks?: ReactNode;
}) {
  const { asOfDate, ownerScope } = summary.query;
  const lookup = useMemo(() => indexRecords(data, asOfDate), [data, asOfDate]);
  const ownerName =
    ownerScope === "all"
      ? "全部归属"
      : ownerScope.ownerId === "self"
        ? "本人"
        : (data.owners.find((o) => o.id === ownerScope.ownerId)?.name ??
          "所选归属");
  const comparison = useMemo(() => {
    if (!showComparison) return;
    try {
      return startupComparison(summary, startupSnapshot(data));
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }, [showComparison, data, summary]);
  const describe = (ref: StartupReference) =>
    lookup(ref)?.label ?? "原记录已移出当前范围";
  function onOpen(ref: StartupReference) {
    const target = lookup(ref);
    if (!target) return;
    if (target.route === "item")
      routes.item(target.id, ownerScope === "all" ? "" : ownerScope.ownerId);
    else routes[target.route](target.id);
  }
  return (
    <StartupCard
      summary={summary}
      ownerName={ownerName}
      describe={describe}
      onOpen={onOpen}
      onPlan={(key) => {
        const posting = data.postings.find((p) => p.periodKey === key);
        if (posting) routes.charge(posting.sourceId);
      }}
      onSalary={onSalary}
      paymentLinks={paymentLinks}
      comparison={
        comparison === null ? (
          <p>历史估算超出范围，请核对原记录</p>
        ) : (
          comparison && (
            <StartupChanges
              result={comparison}
              describe={describe}
              onOpen={onOpen}
              ownerName={ownerName}
            />
          )
        )
      }
      returnLabel={onSalary ? "返回总账" : "返回本人估算"}
    />
  );
}
