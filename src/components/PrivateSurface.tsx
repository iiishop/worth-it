import {
  useContext,
  useLayoutEffect,
  useInsertionEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useIsPresent } from "motion/react";
import { Privacy } from "../pages/pay/Privacy";

export function useMasked() {
  return !!useContext(Privacy)?.masked;
}

function host() {
  const node = document.createElement("div");
  node.style.display = "contents";
  return node;
}

// A lock is not an edit-session boundary. Keep the same React owner (including
// pending async work), but disconnect the whole surface before the next paint.
// Workspace changes the key on restore. Never instantiate private UI on cold start.
export function PrivateSurface({ children }: { children: ReactNode }) {
  const masked = useMasked();
  const [node] = useState(host);
  const [started, start] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (masked) return;
    slot.current!.append(node);
    start(true);
    return () => node.remove();
  }, [masked, node]);
  return (
    <>
      <div ref={slot} className="privateSlot" style={{ display: "contents" }} />
      {started && createPortal(children, node)}
    </>
  );
}

// Body portals must follow the same lock even while Motion retains an exit.
export function usePrivatePortal() {
  const masked = useMasked();
  const [node] = useState(host);
  useInsertionEffect(() => {
    if (masked) return;
    document.body.append(node);
    return () => node.remove();
  }, [masked, node]);
  return node;
}

// Android may background the WebView before delivering change. Only the
// empty file receiver stays connected, never its label, preview or editor.
export function SessionFile({ onChange, ...props }: ComponentProps<"input">) {
  const masked = useMasked();
  const [node] = useState(() => document.createElement("span"));
  const slot = useRef<HTMLSpanElement>(null);
  const [version, renew] = useState(0);
  const present = useIsPresent();
  const [pending, choosing] = useState(false);
  useLayoutEffect(() => {
    const cancel = () => {
      choosing(false);
      renew((v) => v + 1);
    };
    node.addEventListener("cancel", cancel, true);
    return () => node.removeEventListener("cancel", cancel, true);
  }, [node]);
  useLayoutEffect(() => {
    if (masked && !pending) return;
    node.style.display = masked ? "none" : "contents";
    (masked ? document.body : slot.current!).append(node);
    return () => node.remove();
  }, [node, masked, masked && pending]);
  return (
    <>
      <span style={{ display: "contents" }} ref={slot} />
      {createPortal(
        <input
          {...props}
          key={version}
          onClick={() => choosing(true)}
          onChange={(e) => {
            if (!present || !node.isConnected || !e.currentTarget.isConnected) {
              e.currentTarget.value = "";
              return;
            }
            choosing(false);
            onChange?.(e);
            renew((v) => v + 1);
          }}
        />,
        node,
      )}
    </>
  );
}
