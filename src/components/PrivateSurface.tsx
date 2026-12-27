import {
  createContext,
  useContext,
  useCallback,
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

// Only workspace descendants are suspended. Salary lives outside this scope.
const Suspended = createContext(false);
export function useWorkspacePaused() {
  return useContext(Suspended);
}

// Capture the focused control before removing its host. The workspace
// returns focus only once, after every nested portal has resumed.
function useSurfaceHost() {
  const [node] = useState(host);
  const focus = useContext(Privacy)?.suspendedFocus;
  const attach = useCallback(
    (parent: HTMLElement) => {
      parent.append(node);
      return () => {
        const current = document.activeElement;
        if (focus && current instanceof HTMLElement && node.contains(current))
          focus.current = current;
        node.remove();
      };
    },
    [node, focus],
  );
  return { node, attach };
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
  const paused = !!useContext(Privacy)?.workspacePaused;
  const { node, attach } = useSurfaceHost();
  const [started, start] = useState(false);
  // Place the host before descendant layout effects, including the first
  // reveal from a cold salary page. Focus can then return in this commit.
  const mount = useCallback(
    (slot: HTMLDivElement | null) => {
      if (!slot) return;
      start(true);
      return attach(slot);
    },
    [attach],
  );
  return (
    <>
      <div
        ref={paused ? null : mount}
        className="privateSlot"
        style={{ display: "contents" }}
      />
      {(started || !paused) &&
        createPortal(
          <Suspended.Provider value={paused}>{children}</Suspended.Provider>,
          node,
        )}
    </>
  );
}

// Body portals must follow the same lock even while Motion retains an exit.
export function usePrivatePortal() {
  const paused = useWorkspacePaused();
  const { node, attach } = useSurfaceHost();
  useInsertionEffect(() => {
    if (paused) return;
    return attach(document.body);
  }, [paused, attach]);
  return node;
}

// Android may background the WebView before delivering change. Only the
// empty file receiver stays connected, never its label, preview or editor.
export function SessionFile({ onChange, ...props }: ComponentProps<"input">) {
  const paused = useWorkspacePaused();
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
    if (paused && !pending) return;
    node.style.display = paused ? "none" : "contents";
    (paused ? document.body : slot.current!).append(node);
    return () => node.remove();
  }, [node, paused, paused && pending]);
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
