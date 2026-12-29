import { Actions } from "../components/Actions";
import { ChevronUp, ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { Choice } from "../components/Parts";
import { Owner } from "./Labels";
import { library } from "../data/library";
import { pulse } from "../services/haptics";
import type { OwnerRecord } from "../domain/model";
import type { Snapshot } from "./Home";
export function Owners({
  data: { owners, items },
  removed,
}: {
  data: Snapshot;
  removed: (id: string) => void;
}) {
  const [row, set] = useState<OwnerRecord>(),
    [deleting, confirm] = useState(false),
    [message, tell] = useState(""),
    [busy, lock] = useState(false);
  const baseline = useRef<OwnerRecord | undefined>(undefined);
  const guard = useRef(false);
  function edit(o?: OwnerRecord) {
    baseline.current = owners.find((v) => v.id === o?.id);
    set(o);
    confirm(false);
    tell("");
    pulse();
  }
  async function run(action: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    lock(true);
    try {
      await action();
      edit();
      tell("归属已更新");
    } catch {
      tell("未保存，请核对名称或重新打开");
    } finally {
      guard.current = false;
      lock(false);
    }
  }
  function writeOwner(row: OwnerRecord, remove = false) {
    return library.transaction(
      "rw",
      library.owners,
      library.items,
      library.cashFlows,
      library.charges,
      library.pools,
      async () => {
        const persisted = await library.owners.get(row.id);
        if (JSON.stringify(persisted) !== JSON.stringify(baseline.current))
          throw Error("归属已变化");
        if (!remove) return library.upsertOwner(row);
        const expected = items
          .filter((i) => i.ownerId === row.id)
          .map((i) => i.id)
          .sort();
        const actual = (
          await library.items.where("ownerId").equals(row.id).primaryKeys()
        ).sort();
        if (JSON.stringify(expected) !== JSON.stringify(actual))
          throw Error("物品已变化");
        await library.moveToSelfAndRemoveOwner(row.id);
      },
    );
  }
  function move(n: number, d: number) {
    const ids = owners.map((o) => o.id);
    ids.splice(n + d, 0, ...ids.splice(n, 1));
    void run(() => library.reorderOwners(ids));
  }
  return (
    <section className="paper" inert={busy}>
      <div className="between">
        <h2>归属管理</h2>
        <button
          className="soft"
          onClick={() =>
            edit({
              id: crypto.randomUUID(),
              name: "",
              colorToken: "blue",
              icon: "users",
              isBuiltIn: false,
              order: Math.max(...owners.map((o) => o.order)) + 1,
            })
          }
        >
          新增归属
        </button>
      </div>
      {owners.map((o, n) => (
        <div className="between ownerLine" key={o.id}>
          <Owner row={o} />
          {n === 0 ? (
            <small>默认</small>
          ) : (
            <div>
              {n > 1 && (
                <button
                  aria-label={"上移" + o.name}
                  onClick={() => move(n, -1)}
                >
                  <ChevronUp size={16} />
                </button>
              )}
              {n < owners.length - 1 && (
                <button aria-label={"下移" + o.name} onClick={() => move(n, 1)}>
                  <ChevronDown size={16} />
                </button>
              )}
              <button onClick={() => edit(o)}>管理</button>
            </div>
          )}
        </div>
      ))}
      {row && (
        <Actions
          title={deleting ? "删除归属" : "编辑归属"}
          close={() => edit()}
        >
          <div inert={busy} className="stack">
            {deleting ? (
              <>
                <p>
                  删除「{row.name}」？
                  {items.filter((i) => i.ownerId === row.id).length}{" "}
                  件物品将移到「我的」，照片和金额保留。
                </p>
                <button onClick={() => confirm(false)}>取消</button>
                <button
                  className="danger"
                  onClick={() =>
                    run(async () => {
                      await writeOwner(row, true);
                      removed(row.id);
                    })
                  }
                >
                  移入我的并删除
                </button>
              </>
            ) : (
              <>
                <label>
                  归属名称
                  <input
                    value={row.name}
                    onChange={(e) => set({ ...row, name: e.target.value })}
                  />
                </label>
                <Choice
                  label="归属图标"
                  value={row.icon}
                  select={(icon) => set({ ...row, icon })}
                  options={[
                    ["gift", "礼物"],
                    ["heart", "心形"],
                    ["users", "家人"],
                    ["user", "个人"],
                  ]}
                />
                <Choice
                  label="归属配色"
                  value={row.colorToken}
                  select={(colorToken) => set({ ...row, colorToken })}
                  options={[
                    ["rose", "玫瑰"],
                    ["blue", "钴蓝"],
                    ["ice", "冰晶"],
                  ]}
                />
                <Owner row={row} />
                <div className="row wrap">
                  <button onClick={() => edit()}>取消</button>
                  {owners.some((o) => o.id === row.id && !o.isPreset) && (
                    <button className="danger" onClick={() => confirm(true)}>
                      删除归属
                    </button>
                  )}
                  <button
                    className="primary"
                    onClick={() => {
                      if (
                        !row.name.trim() ||
                        row.name.trim() === "全部" ||
                        owners.some(
                          (o) => o.id !== row.id && o.name === row.name.trim(),
                        )
                      )
                        return tell("请填写不重复的名称，不能使用「全部」");
                      void run(() => writeOwner(row));
                    }}
                  >
                    保存归属
                  </button>
                </div>
              </>
            )}
            {message && <em>{message}</em>}
          </div>
        </Actions>
      )}
      {!row && message && <p role="status">{message}</p>}
    </section>
  );
}
