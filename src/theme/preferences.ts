import { useLayoutEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { library } from "../data/library";
import { settingsSchema, type AppSettings } from "../domain/model";
import { pulse, setHaptics } from "../services/haptics";
const native =
  Capacitor.getPlatform() === "android"
    ? registerPlugin<{
        apply(options: {
          mode: string;
          confirmed: boolean;
        }): Promise<{ light: boolean; gestureBottom?: number }>;
      }>("WindowTheme")
    : undefined;
function paint(light: boolean) {
  const root = document.documentElement;
  root.dataset.theme = light ? "light" : "dark";
  root.style.colorScheme = root.dataset.theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", light ? "#F3F6FB" : "#090B10");
}
function useTheme(mode?: AppSettings["themeMode"], confirmed = false) {
  useLayoutEffect(() => {
    if (!mode) return;
    const query = matchMedia("(prefers-color-scheme: light)");
    let version = 0;
    function sync() {
      const id = ++version;
      if (confirmed)
        try {
          localStorage.setItem("appearance", mode!);
        } catch {
          /* IndexedDB remains authoritative */
        }
      paint(mode === "system" ? query.matches : mode === "light");
      void native?.apply({ mode: mode!, confirmed }).then(
        (result) => {
          if (id !== version || !result) return;
          paint(result.light);
          if (result.gestureBottom !== undefined)
            document.documentElement.style.setProperty(
              "--gesture-bottom",
              result.gestureBottom + "px",
            );
        },
        () => {},
      );
    }
    sync();
    window.addEventListener("focus", sync);
    query.addEventListener("change", sync);
    window.addEventListener("appearanceChanged", sync);
    return () => {
      version++;
      window.removeEventListener("focus", sync);
      query.removeEventListener("change", sync);
      window.removeEventListener("appearanceChanged", sync);
    };
  }, [mode, confirmed]);
}
type Patch = Partial<AppSettings>;
// An immediate reload can abort an IndexedDB transaction after the visible
// switch moved. Journal only display and download choices in this tab.
const journal = "worthit-pending-preferences";
const choices = settingsSchema
  .pick({
    themeMode: true,
    cardMaterialEnabled: true,
    hapticsEnabled: true,
    investmentsEnabled: true,
    currencySymbol: true,
    downloadLanes: true,
  })
  .partial();
function checkpoint(change?: Patch) {
  try {
    if (change) sessionStorage.setItem(journal, JSON.stringify(change));
    else sessionStorage.removeItem(journal);
  } catch {
    /* Storage can be unavailable in a restricted WebView. */
  }
}
function persist(patch: Patch) {
  return library.transaction(
    "rw",
    library.settings,
    library.marketChecks,
    async () => {
      if (patch.investmentsEnabled === false)
        await library.marketChecks.where("key").startsWith("eod:").delete();
      await library.saveSettings({
        ...(await library.preferences()),
        ...patch,
      });
    },
  );
}
export async function recoverPreferences() {
  try {
    const raw = sessionStorage.getItem(journal);
    if (!raw) return;
    const pending = JSON.parse(raw);
    const validated = choices.parse(pending);
    const patch = Object.fromEntries(
      Object.entries(validated).filter(([key]) => Object.hasOwn(pending, key)),
    );
    await persist(patch);
  } catch {
    /* Keep the last committed settings if the journal isn't usable. */
  } finally {
    checkpoint();
  }
}
export function usePreferences(stored?: AppSettings) {
  const [pending, show] = useState<Patch>({});
  const [failed, fail] = useState<Patch>();
  const uncommitted = useRef<Patch>({});
  const latest = useRef<Patch>({}),
    writing = useRef<Promise<void> | undefined>(undefined);
  const settings = stored && { ...stored, ...pending };
  useTheme(settings?.themeMode, pending.themeMode === undefined);
  useLayoutEffect(() => {
    setHaptics(settings?.hapticsEnabled ?? false);
  }, [settings?.hapticsEnabled]);
  useLayoutEffect(() => {
    if (!stored || writing.current) return;
    if (
      Object.keys(pending).length &&
      Object.entries(pending).every(
        ([k, v]) => stored[k as keyof AppSettings] === v,
      )
    )
      show({});
  }, [stored, pending]);
  async function save(change: Patch) {
    uncommitted.current = { ...uncommitted.current, ...change };
    checkpoint(uncommitted.current);
    latest.current = { ...latest.current, ...change };
    show((old) => ({ ...old, ...change }));
    fail(undefined);
    if (change.hapticsEnabled !== undefined) setHaptics(change.hapticsEnabled);
    if (change.investmentsEnabled !== false) pulse("Light", "preferences");
    // Callers that depend on a committed preference must also await a queued patch.
    return (writing.current ??= flush());
  }
  async function flush() {
    while (Object.keys(latest.current).length) {
      const patch = latest.current;
      latest.current = {};
      try {
        await persist(patch);
        uncommitted.current = { ...latest.current };
        if (Object.keys(latest.current).length) checkpoint(latest.current);
      } catch {
        if (Object.keys(latest.current).length)
          latest.current = { ...patch, ...latest.current };
        else {
          fail(patch);
          show({});
        }
      }
    }
    checkpoint();
    uncommitted.current = {};
    writing.current = undefined;
    show((old) => ({ ...old }));
  }
  return { settings, save, failed };
}
