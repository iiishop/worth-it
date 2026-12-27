import { useWorkspacePaused, usePrivatePortal } from "./PrivateSurface";
import { createPortal } from "react-dom";
import { useLayoutEffect, type ReactNode } from "react";
import { Layer } from "./Layer";
import { pulse } from "../services/haptics";

export function Actions({
  title,
  dismissLabel = "完成",
  close,
  children,
}: {
  title: string;
  dismissLabel?: string;
  close: () => void;
  children: ReactNode;
}) {
  const portal = usePrivatePortal(),
    paused = useWorkspacePaused();
  useLayoutEffect(() => {
    if (paused) return;
    const root = document.getElementById("root")!;
    const was = root.inert,
      overflow = document.body.style.overflow;
    root.inert = true;
    document.body.style.overflow = "hidden";
    return () => {
      root.inert = was;
      document.body.style.overflow = overflow;
    };
  }, [paused]);
  return createPortal(
    <Layer label={title} close={close}>
      <div className="handle" />
      <div className="actions stack">
        <header>
          <h2>{title}</h2>
          <button
            onClick={() => {
              pulse();
              close();
            }}
          >
            {dismissLabel}
          </button>
        </header>
        {children}
      </div>
    </Layer>,
    portal,
  );
}
