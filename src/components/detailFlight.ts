import { useLayoutEffect, useRef, type RefObject } from "react";
import { usePresence, type MotionValue } from "motion/react";
import { cardExpandSpring } from "../theme/motion";
import "./detailFlight.css";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
const frequency = Math.sqrt(cardExpandSpring.stiffness / cardExpandSpring.mass);
// Critical damping (576/48/1). Sample the same continuous path on reversal.
function spring(ms: number) {
  const t = (frequency * ms) / 1000;
  return 1 - (1 + t) * Math.exp(-t);
}
function visible(box: DOMRect) {
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.top < innerHeight &&
    box.right > 0 &&
    box.left < innerWidth
  );
}
function sourceFor(panel: HTMLElement) {
  const { source, detailId } = panel.dataset;
  if (!detailId || !source) return;
  const id = '[data-item-id="' + CSS.escape(detailId) + '"]';
  const scope = '[data-source="' + CSS.escape(source) + '"]';
  const card = document.querySelector<HTMLElement>(
    `main ${scope} ${id}, main ${scope}${id}`,
  );
  return card?.querySelector<HTMLElement>('[data-anchor="surface"]') ?? card;
}

// Until 25% travel only the frozen source runs and photo are painted.
// Their swept bounds grow monotonically from the card. Find the largest
// prefix clear of every moving part, using geometry only at setup.
const captionEnd = 0.25;
type BoundsAt = (p: number, lift: number) => DOMRect;
function clearUntil(box: DOMRect, paths: BoundsAt[], maxLift: number) {
  const starts = paths.map((path) => path(0, 0));
  const clear = (p: number) =>
    paths.every((path, i) => {
      const a = starts[i],
        b = path(p, 0);
      // A re-open can also cancel a drag while the panel returns to y=0.
      const top = maxLift ? path(p, maxLift).top : b.top;
      return (
        Math.max(a.right, b.right) <= box.left ||
        Math.min(a.left, b.left) >= box.right ||
        Math.max(a.bottom, b.bottom) <= box.top ||
        Math.min(a.top, top) >= box.bottom
      );
    });
  if (clear(captionEnd)) return captionEnd;
  let lo = 0,
    hi = captionEnd;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (clear(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

type Draw = (p: number, lift: number, hold: number) => void;
// The days run is identical at both ends. Move the actual label, including
// any horizontal fitting applied to the card, without painting a second copy.
function daysTrack(
  from: HTMLElement,
  to: HTMLElement,
  clean: Array<() => void>,
  paths: BoundsAt[],
  amount: HTMLElement | undefined,
  title: HTMLElement | undefined,
  edgeTravel: number,
): Draw {
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  // The two runs start side by side and end stacked. Follow the right
  // edge until the widening amount clears the label vertically.
  const overlap = amount
    ? Math.max(0, a.bottom - amount.getBoundingClientRect().top)
    : 0;
  const gap = title
    ? Math.max(1, b.top - title.getBoundingClientRect().bottom)
    : b.height;
  const drift = edgeTravel + a.right - b.right;
  to.dataset.flightTarget = "";
  clean.push(() => {
    delete to.dataset.flightTarget;
    to.style.removeProperty("--flight-transform");
  });
  const bounds = (p: number, lift: number) =>
    new DOMRect(
      mix(a.x, b.x, p) + Math.min(p, ((1 - p) * overlap) / gap) * drift,
      mix(a.y, b.y - lift, p) - Math.min(p * gap, (1 - p) * overlap),
      mix(a.width, b.width, p),
      mix(a.height, b.height, p),
    );
  paths.push(bounds);
  return (p, lift) => {
    const r = bounds(p, lift);
    to.style.setProperty(
      "--flight-transform",
      `translate3d(${r.x - b.x}px,${r.y - b.y + lift}px,0) scale(${r.width / b.width},${r.height / b.height})`,
    );
  };
}

function pair(
  from: HTMLElement,
  to: HTMLElement,
  layer: HTMLElement,
  cleanupList: Array<() => void>,
  turn: number,
  sourceEdge: number,
  targetEdge: number,
  paths: BoundsAt[],
): Draw {
  const a = from.getBoundingClientRect(),
    b = to.getBoundingClientRect();
  const start = getComputedStyle(from),
    end = getComputedStyle(to);
  const photo = to.classList.contains("cover");
  const title = to.matches("h1");
  const metric = to.closest(".dailyPair");
  if (metric instanceof HTMLElement) metric.dataset.movingAmount = "";
  const ratio = parseFloat(start.fontSize) / parseFloat(end.fontSize);
  // The expanded title can occupy several lines even while the frozen
  // single-line label is still visible. Reserve its moving bottom edge.
  const stack = title
    ? to.parentElement?.querySelector<HTMLElement>(":scope > .stack")
    : null;
  const clearance = stack
    ? Math.max(0, a.top + b.height * ratio - b.bottom)
    : 0;
  const lineOffset = title
    ? (parseFloat(end.lineHeight) * ratio - parseFloat(start.lineHeight)) / 2
    : 0;
  const image = photo ? from.querySelector("img") : null;
  const aspect =
    image instanceof HTMLImageElement
      ? image.naturalWidth / image.naturalHeight
      : 0;
  const fit = (r: DOMRect) => Math.min(r.width / aspect, r.height);
  const mediaScale = aspect ? fit(a) / fit(b) : 1;
  const radius = parseFloat(start.borderRadius),
    targetRadius = parseFloat(end.borderRadius);
  // Keep the ellipsized line at its original width; never reflow a moving title.
  const line = document.createElement("span");
  if (!photo) {
    if (title) line.dataset.shortTitle = "";
    line.textContent = from.firstChild?.textContent ?? "";
    Object.assign(line.style, {
      position: "absolute",
      left: "0",
      top: "0",
      fontFamily: start.fontFamily,
      fontSize: start.fontSize,
      lineHeight: start.lineHeight,
      fontWeight: start.fontWeight,
      color: start.color,
      letterSpacing: start.letterSpacing,
      width: a.width + "px",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      transformOrigin: "0 0",
      pointerEvents: "none",
    });
    line.setAttribute("aria-hidden", "true");
    const unit = from.querySelector("small");
    if (unit) {
      const copy = unit.cloneNode(true) as HTMLElement;
      const style = getComputedStyle(unit);
      Object.assign(copy.style, {
        fontSize: style.fontSize,
        marginLeft: style.marginLeft,
        color: style.color,
      });
      line.append(copy);
    }
    layer.append(line);
  }
  if (!from.closest(".cardFace")) from.dataset.flightSource = "";
  to.dataset.flightTarget = "";
  cleanupList.push(() => {
    delete from.dataset.flightSource;
    delete to.dataset.flightTarget;
    line.remove();
    stack?.style.removeProperty("--flight-clearance");
    metric?.removeAttribute("data-moving-amount");
    if (metric instanceof HTMLElement)
      metric.style.removeProperty("--amount-offset");
    for (const key of ["transform", "radius", "media", "alpha"])
      to.style.removeProperty("--flight-" + key);
  });
  function project(p: number, lift: number) {
    // Above a horizontal card, lift first. Only spend the remaining
    // vertical clearance on widening the photo and sliding the text left.
    const lateral = photo || title ? clamp((p - turn) / (1 - turn)) : p;
    const x = mix(a.x, b.x, lateral),
      y = mix(a.y, b.y - lift, p);
    const available = mix(sourceEdge, targetEdge, p) - x;
    const sx = photo
      ? mix(a.width / b.width, 1, lateral)
      : mix(ratio, 1, lateral);
    const sy = photo ? mix(a.height / b.height, 1, lateral) : sx;
    const shortScale = title
      ? Math.min(available / a.width, sx / ratio)
      : sx / ratio;
    const lineY = y + lineOffset * shortScale * lateral;
    return { lateral, x, y, available, sx, sy, shortScale, lineY };
  }
  paths.push((p, lift) => {
    const { x, y, sx, sy, shortScale, lineY } = project(p, lift);
    return photo
      ? new DOMRect(x, y, b.width * sx, b.height * sy)
      : new DOMRect(x, lineY, a.width * shortScale, a.height * shortScale);
  });
  return (p, lift) => {
    const { lateral, x, y, available, sx, sy, shortScale, lineY } = project(
      p,
      lift,
    );
    if (metric instanceof HTMLElement) {
      metric.style.setProperty(
        "--amount-offset",
        Math.min(0, y - b.y + lift) + "px",
      );
    }
    stack?.style.setProperty("--flight-clearance", clearance * (1 - p) + "px");

    to.style.setProperty(
      "--flight-transform",
      `translate3d(${x - b.x}px,${y - b.y + lift}px,0) scale(${sx},${sy})`,
    );
    if (photo) {
      const r = mix(radius, targetRadius, p);
      to.style.setProperty("--flight-radius", `${r / sx}px / ${r / sy}px`);
      const size = mix(mediaScale, 1, lateral);
      to.style.setProperty("--flight-media", `${size / sx} ${size / sy}`);
    } else {
      // Keep both runs at the same effective glyph size and baseline.
      // On the right column the expanded line may not yet fit the shell.
      const space = clamp(
        (available - b.width * sx) / Math.max(1, targetEdge - b.right),
      );
      const blend = title
        ? clamp((lateral - 0.58) / 0.37) * space
        : clamp((p - 0.32) / 0.46);
      line.style.transform = `translate3d(${x}px,${lineY}px,0) scale(${shortScale})`;
      line.style.opacity = String(1 - blend);
      if (line.lastElementChild instanceof HTMLElement)
        line.lastElementChild.style.opacity = String(1 - clamp(p * 4));
      to.style.setProperty("--flight-alpha", String(blend));
    }
  };
}

function prepare(panel: HTMLElement, source: HTMLElement, maxLift: number) {
  const layer = panel.parentElement!;
  const a = source.getBoundingClientRect(),
    b = panel.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(source).borderRadius) || 0;
  const clean: Array<() => void> = [];
  const tracks: Draw[] = [];
  const paths: BoundsAt[] = [];
  let reserve = 0;
  const pairs = new Map<string, { origin: HTMLElement; target: HTMLElement }>();
  for (const target of panel.querySelectorAll<HTMLElement>("[data-anchor]")) {
    const anchor = source.querySelector<HTMLElement>(
      '[data-anchor="' + target.dataset.anchor + '"]',
    );
    const origin = anchor?.querySelector<HTMLElement>(".cover") ?? anchor;
    if (
      origin &&
      getComputedStyle(origin).visibility === "visible" &&
      visible(origin.getBoundingClientRect()) &&
      visible(target.getBoundingClientRect())
    ) {
      pairs.set(target.dataset.anchor!, { origin, target });
    }
  }
  // With no remaining anchors a shrinking shell would cover a blank card.
  if (!pairs.size) return null;
  const cover = pairs.get("photo"),
    title = pairs.get("title");
  let turn = 0;
  if (cover && title) {
    const start = cover.origin.getBoundingClientRect();
    const overlap = start.bottom - title.origin.getBoundingClientRect().top;
    const clearance =
      title.target.getBoundingClientRect().top -
      cover.target.getBoundingClientRect().top -
      start.height;
    if (overlap > 0 && clearance > 0) turn = overlap / (overlap + clearance);
  }
  for (const { origin, target } of pairs.values())
    tracks.push(
      target.dataset.anchor === "days"
        ? daysTrack(
            origin,
            target,
            clean,
            paths,
            pairs.get("metric")?.origin,
            title?.target,
            b.right - a.right,
          )
        : pair(origin, target, layer, clean, turn, a.right, b.right, paths),
    );
  // Keep the original button painted and focusable under an opaque surface.
  // Fade unmatched source parts above the shell, including scrolled-out pairs.
  const card = source.matches(".cardFace");
  if (card) {
    for (const part of source.querySelectorAll<HTMLElement>(
      ".cardSub,.cardExchange,.corner,.cardMetric,.title,.cover",
    )) {
      if (part.matches(".cardSub") && pairs.has("days")) continue;
      const key = part.closest<HTMLElement>("[data-anchor]")?.dataset.anchor;
      if (key && pairs.get(key)?.origin === part) continue;
      const box = part.getBoundingClientRect();
      const caption = part.cloneNode(true) as HTMLElement;
      caption.removeAttribute("data-anchor");
      caption.dataset.caption = key ?? "";
      if (part.matches(".title"))
        Object.assign(caption.style, {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          fontWeight: getComputedStyle(part).fontWeight,
        });
      caption.setAttribute("aria-hidden", "true");
      const style = getComputedStyle(part);
      Object.assign(caption.style, {
        position: "absolute",
        left: box.x + "px",
        top: box.y + "px",
        width: style.width,
        transform: style.transform,
        transformOrigin: "0 0",
        height: box.height + "px",
        margin: "0",
        color: style.color,
        background: style.background,
        padding: style.padding,
        borderRadius: style.borderRadius,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        pointerEvents: "none",
      });
      layer.append(caption);
      const limit = clearUntil(box, paths, maxLift);
      // Adjacent lines can have no free travel at all. Keep the anchors
      // at their card endpoint for a short reversible crossfade in that case.
      const fadeMs = 72;
      const freeMs = fadeMs * Math.sqrt(limit / captionEnd);
      reserve = Math.max(reserve, fadeMs - freeMs);
      tracks.push((p, _, hold) => {
        const elapsed = fadeMs * Math.sqrt(p / captionEnd);
        const fraction = clamp((freeMs - elapsed + hold) / fadeMs);
        caption.style.opacity = String(
          fraction * fraction * (3 - 2 * fraction),
        );
      });
      clean.push(() => caption.remove());
    }
  }
  const shell = document.createElement("div");
  shell.className = "flightSurface";
  layer.prepend(shell);
  panel.dataset.flight = "";
  return {
    reserve,
    draw(
      p: number,
      header: number,
      extras: number,
      lift: number,
      hold: number,
    ) {
      const w = mix(a.width, b.width, p),
        h = mix(a.height, b.height, p);
      const left = mix(a.x, b.x, p) - b.x,
        top = mix(a.y, b.y - lift, p) - b.y + lift;
      panel.style.clipPath = `inset(${top}px ${b.width - w - left}px ${b.height - h - top}px ${left}px round ${radius * (1 - p)}px)`;
      shell.style.transform = `translate3d(${mix(a.x, b.x, p)}px,${mix(a.y, b.y - lift, p)}px,0) scale(${w / b.width},${h / b.height})`;
      shell.style.borderRadius = `${(radius * (1 - p) * b.width) / w}px / ${(radius * (1 - p) * b.height) / h}px`;
      if (card)
        shell.style.setProperty("--card-tint", String(1 - clamp(p * 3)));
      else shell.style.opacity = String(clamp(p * 3));
      for (const track of tracks) track(p, lift, hold);
      panel.style.setProperty(
        "--header",
        String(header * clamp((p - 0.88) / 0.115)),
      );
      panel.style.setProperty(
        "--extras",
        String(extras * clamp((p - 0.945) / 0.05)),
      );
    },
    clear() {
      shell.remove();
      panel.style.removeProperty("clip-path");
      clean.forEach((fn) => fn());
      delete panel.dataset.flight;
      panel.style.removeProperty("--header");
      panel.style.removeProperty("--extras");
    },
  };
}

export function useDetailFlight(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  quiet: boolean,
  drag: MotionValue<number>,
  onEntered?: () => void,
) {
  const [present, remove] = usePresence(enabled);
  const progress = useRef({
    value: 0,
    header: 0,
    extras: 0,
    hold: undefined as number | undefined,
  });
  const entered = useRef(onEntered);
  const exit = useRef(remove);
  useLayoutEffect(() => {
    entered.current = onEntered;
    exit.current = remove;
  });
  useLayoutEffect(() => {
    if (!enabled || !ref.current) return;
    const panel = ref.current,
      layer = panel.parentElement!;
    const main = document.querySelector("main")!;
    const source = sourceFor(panel);
    if (
      present &&
      progress.current.value === 1 &&
      progress.current.extras === 1 &&
      !drag.get()
    )
      return;
    const offset = present ? drag.get() : 0;
    const shared =
      !quiet && source && visible(source.getBoundingClientRect())
        ? prepare(panel, source, offset)
        : null;
    // AnimatePresence can revive the very same panel during a pull-back.
    // Bring the drag offset home on the same clock as the measured anchors.
    const start = progress.current;
    const reserve = shared?.reserve ?? 0;
    const initialHold = start.hold ?? reserve;
    const delay = present ? initialHold : 40 * start.extras;
    const travel = shared
      ? !present && start.value === 0
        ? 0
        : 320
      : quiet
        ? 80
        : 120;
    const duration = shared
      ? delay + travel + (present ? 0 : Math.max(0, reserve - initialHold))
      : travel;
    let frame = 0;
    const time = performance.now();
    // Stop projecting stale geometry when the viewport changes mid-flight.
    const settle = () => draw(time + duration);
    window.addEventListener("resize", settle);
    function clear() {
      window.removeEventListener("resize", settle);
      cancelAnimationFrame(frame);
      shared?.clear();
      main.style.removeProperty("opacity");
      layer.style.removeProperty("opacity");
    }
    function draw(now: number) {
      const ms = Math.max(0, now - time);
      const done = ms >= duration;
      const step =
        done || !travel
          ? 1
          : shared
            ? spring(Math.min(travel, Math.max(0, ms - delay))) / spring(travel)
            : ms / duration;
      const value = mix(start.value, present ? 1 : 0, step);
      const fade = (v: number, offset: number) =>
        present
          ? mix(v, 1, clamp((ms - offset) / 160))
          : v * (1 - clamp(ms / 110));
      const header = fade(start.header, 30),
        extras = fade(start.extras, 70);
      const hold = present
        ? Math.max(0, initialHold - ms)
        : Math.min(reserve, initialHold + Math.max(0, ms - delay - travel));
      progress.current = { value, header, extras, hold };
      const lift = offset * step;
      if (offset) drag.set(offset - lift);
      if (shared) {
        shared.draw(value, header, extras, lift, hold);
        main.style.opacity = String(1 - 0.6 * value);
      } else {
        layer.style.opacity = String(value);
        main.style.opacity = String(1 - 0.4 * value);
      }
      if (done) {
        if (present) {
          clear();
          entered.current?.();
        } else {
          // Paint the complete card once before removing its projection.
          window.removeEventListener("resize", settle);
          frame = requestAnimationFrame(() => {
            clear();
            layer.style.opacity = "0";
            exit.current?.();
          });
        }
      } else frame = requestAnimationFrame(draw);
    }
    draw(time);
    return clear;
  }, [enabled, ref, present, quiet, drag]);
}
