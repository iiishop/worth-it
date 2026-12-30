import { useRef, useState } from "react";
import { Layer } from "../components/Layer";
import { Sheet } from "../components/Exchange";
import { library } from "../data/library";
import { pulse } from "../services/haptics";
import type { Snapshot } from "./Home";
import type { Kind } from "./Quick";
import { PositionForm } from "./PositionForm";
import { PlanForm } from "./pay/PlanForm";
import { Changed, writePlan, saveWithHistory } from "./pay/tickets";
import { createGroups, type Entry, type Extension } from "./createEntries";
import "./createMenu.css";

type Position = Extract<Entry, { type: "position" }>;
type Target =
  | Position
  | Extract<Entry, { type: "plan" }>
  | { type: "confirm"; entry: Position };

export function CreateMenu({
  data,
  today,
  refreshDay,
  posted,
  enable,
  close,
  edit,
  openPool,
  quick,
  quickDraft,
  poolDraft,
  hasDraft,
  extra,
}: {
  data: Snapshot;
  today: string;
  refreshDay: () => void;
  posted: (keys: string[]) => void;
  enable: () => Promise<void>;
  close: (message?: string) => void;
  openPool: () => void;
  quick: () => void;
  quickDraft: boolean;
  poolDraft: boolean;
  edit: (kind: Kind) => void;
  hasDraft: (kind: Kind) => boolean;
  extra?: Extension;
}) {
  const [target, show] = useState<Target>();
  const saving = useRef(false);
  const [busy, working] = useState(false);
  const [error, report] = useState("");
  function cancel() {
    if (saving.current) return;
    pulse();
    if (target?.type === "confirm") {
      show(undefined);
      report("");
    } else close();
  }
  async function run(task: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    working(true);
    report("");
    try {
      await task();
    } catch (e) {
      report(
        e instanceof Changed
          ? "计划或日期已变化，请重新打开核对"
          : "未能保存，请重试",
      );
      pulse("Warning");
    } finally {
      saving.current = false;
      working(false);
    }
  }
  function choose(entry: Entry) {
    if (saving.current) return;
    if (entry.type === "quick") {
      close();
      quick();
      return;
    }
    if (entry.type === "pool") return openPool();
    if (entry.type === "item") return edit(entry.kind);
    pulse();
    if (entry.type === "extension") {
      close();
      entry.open();
      return;
    }
    if (entry.type === "plan") {
      refreshDay();
      show(entry);
      return;
    }
    if (!data.settings.investmentsEnabled) {
      show({ type: "confirm", entry });
      return;
    }
    void run(async () => {
      show(
        (await library.preferences()).investmentsEnabled
          ? entry
          : { type: "confirm", entry },
      );
    });
  }
  if (target?.type === "plan")
    return (
      <PlanForm
        data={data}
        initial={undefined}
        history={[]}
        seed={target.seed}
        today={today}
        close={cancel}
        busy={busy}
        error={error}
        save={(rule, from) =>
          run(async () => {
            if (rule.firstDue < today)
              posted(
                await saveWithHistory(rule, today, data.settings.baseCurrency),
              );
            else await writePlan(rule, undefined, today, undefined, from);
            pulse("Success");
            close("已保存周期扣费计划");
          })
        }
      />
    );
  if (target?.type === "position")
    return (
      <Sheet label={target.mode} close={cancel}>
        <PositionForm mode={target.mode} saving={saving} done={close} />
      </Sheet>
    );
  if (target?.type === "confirm")
    return (
      <Layer key="confirm" label="启用投资持仓" blocked={busy} close={cancel}>
        <div className="handle" />
        <div className="stack createConfirm">
          <h2>启用投资持仓？</h2>
          <p>统计中将显示净资产视角。启用后继续{target.entry.mode}。</p>
          {error && <em role="alert">{error}</em>}
          <button
            disabled={busy}
            className="primary"
            onClick={() =>
              run(async () => {
                await enable();
                if (!(await library.preferences()).investmentsEnabled)
                  throw Error();
                show(target.entry);
              })
            }
          >
            启用并继续
          </button>
          <button disabled={busy} onClick={cancel}>
            取消
          </button>
        </div>
      </Layer>
    );
  return (
    <Layer label="新增记录" close={cancel} blocked={busy}>
      <div className="handle" />
      <header>
        <h2>新增记录</h2>
        <button onClick={cancel}>取消</button>
      </header>
      <div className="createMenu">
        {createGroups(extra).map((group) => (
          <section key={group.layout} className={group.layout}>
            {group.title && <h3>{group.title}</h3>}
            <div>
              {group.entries.map((entry) => {
                const Icon = entry.icon;
                const resume =
                  (entry.type === "quick" && quickDraft) ||
                  (entry.type === "pool" && poolDraft) ||
                  (entry.type === "item" && hasDraft(entry.kind));
                return (
                  <button
                    aria-label={
                      resume ? entry.label + " 继续填写" : entry.label
                    }
                    aria-description={entry.hint}
                    key={entry.label}
                    onClick={() => choose(entry)}
                  >
                    <Icon size={entry.type === "plan" ? 18 : 22} aria-hidden />
                    <span>
                      {entry.label}
                      {entry.hint && !resume && <small>{entry.hint}</small>}
                      {resume && <small className="resume">继续填写</small>}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {error && <em role="alert">{error}</em>}
      </div>
    </Layer>
  );
}
