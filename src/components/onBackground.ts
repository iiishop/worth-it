// Cancel transient input without closing editors or interrupting writes.
export function onBackground(cancel: () => void) {
  const change = () => {
    if (document.hidden) cancel();
  };
  document.addEventListener("visibilitychange", change);
  window.addEventListener("pagehide", cancel);
  return () => {
    document.removeEventListener("visibilitychange", change);
    window.removeEventListener("pagehide", cancel);
  };
}
