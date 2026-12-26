import { useEffect, useState } from "react";
import { library } from "../data/library";
import { FeedbackButton } from "../components/FeedbackButton";
export function Health() {
  const [state, set] = useState<
    "loading" | "failed" | { count: number; haptics: boolean }
  >("loading");
  useEffect(() => {
    if (state !== "loading") return;
    let current = true;
    async function check() {
      await library.initialize();
      const count = await library.categories.count();
      const { hapticsEnabled } = await library.preferences();
      if (current) set({ count, haptics: hapticsEnabled });
    }
    check().catch(() => {
      if (current) set("failed");
    });
    return () => {
      current = false;
    };
  }, [state]);
  return (
    <main className="mx-auto flex min-h-[90svh] max-w-md flex-col items-start justify-center px-9">
      <p className="font-bold tracking-wide text-emerald-800">WorthIt</p>
      <h1 className="my-5 text-5xl font-bold">记物</h1>
      <p role="status">
        {state === "loading"
          ? "正在打开物品库…"
          : state === "failed"
            ? "无法打开物品库，请检查存储空间和权限。"
            : "本地物品库已就绪 · " + state.count + " 个分类"}
      </p>
      {state !== "loading" && (
        <FeedbackButton
          hapticsEnabled={state !== "failed" && state.haptics}
          onPress={() => set("loading")}
        >
          {state === "failed" ? "重试" : "重新检查"}
        </FeedbackButton>
      )}
    </main>
  );
}
