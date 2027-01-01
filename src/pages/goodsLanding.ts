// Called in the first layout after commit, while the editor still exists for exit.
// Never scroll the gallery or invent a destination for a filtered/virtualized row.
export function landGoods(id: string, quiet: boolean) {
  const card = document.querySelector<HTMLElement>(
    'main .card[data-item-id="' + CSS.escape(id) + '"]',
  );
  const ticket = document.querySelector<HTMLElement>(".goodsTicket");
  if (!card) return false;
  const rect = card.getBoundingClientRect();
  const dock = document.querySelector(".dock")?.getBoundingClientRect();
  if (!rect.width || rect.top < 0 || rect.bottom > (dock?.top || innerHeight))
    return false;
  if (quiet || !ticket) return true;

  const clip = ticket.parentElement!.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.className = "goodsLanding";
  layer.inert = true;
  layer.ariaHidden = "true";
  const animations: Animation[] = [];
  const duration = 380;
  // Gallery entries start a few pixels below their resting position.
  const position = card.parentElement!;
  const matrix = getComputedStyle(position).transform;
  const dy = matrix === "none" ? 0 : new DOMMatrix(matrix).m42;
  for (const [selector, anchor] of [
    [".preview img", "photo"],
    ["input[name=name]", "title"],
    [".goodsEstimate .money, .giftValue:not(:has(.money))", "metric"],
    [".goodsEstimate [data-days]", "days"],
  ]) {
    const from = ticket.querySelector<HTMLElement>(selector);
    const to = card.querySelector<HTMLElement>(
      '[data-anchor="' + anchor + '"]',
    );
    if (!from || !to) continue;
    const a = from.getBoundingClientRect(),
      b = to.getBoundingClientRect();
    if (!a.width || !b.width || a.top < clip.top || a.bottom > clip.bottom)
      continue;
    const copy = document.createElement("span");
    if (from instanceof HTMLImageElement) {
      if (!from.naturalWidth) continue;
      copy.append(from.cloneNode());
    } else {
      copy.textContent = to.textContent;
    }
    const style = getComputedStyle(from);
    Object.assign(copy.style, {
      top: a.top + "px",
      left: a.left + "px",
      width: a.width + "px",
      height: a.height + "px",
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      lineHeight: a.height + "px",
    });
    layer.append(copy);
    const scale =
      anchor === "photo"
        ? b.width / a.width
        : Math.min(
            b.width / a.width,
            parseFloat(getComputedStyle(to).fontSize) /
              parseFloat(style.fontSize),
          );
    const transform =
      "translate(" +
      (b.left - a.left) +
      "px," +
      (b.top - dy - a.top + (b.height - a.height * scale) / 2) +
      "px) scale(" +
      scale +
      ")";
    // Transfer ownership of each visible run. The exiting sheet and the
    // newly mounted gallery must not show duplicate photos or labels.
    animations.push(
      from.animate([{ opacity: 0 }, { opacity: 0 }], {
        duration,
        fill: "both",
      }),
      to.animate(
        [
          { opacity: 0 },
          { opacity: 0, offset: 0.6 },
          { opacity: 1, offset: 0.84 },
          { opacity: 1 },
        ],
        { duration },
      ),
      copy.animate(
        [
          { transform: "none", opacity: 1 },
          { transform, opacity: 1, offset: 0.84 },
          { transform, opacity: 0 },
        ],
        { duration, easing: "cubic-bezier(.2,.58,.26,1)", fill: "both" },
      ),
    );
  }
  if (!animations.length) return true;
  card.closest(".privateSlot")?.append(layer);
  const cancel = () => {
    layer.remove();
    for (const animation of animations) animation.cancel();
    for (const event of events) window.removeEventListener(event, cancel, true);
  };
  const events = ["pointerdown", "keydown", "resize", "pagehide", "scroll"];
  for (const event of events) window.addEventListener(event, cancel, true);
  void Promise.allSettled(animations.map((a) => a.finished)).then(cancel);
  return true;
}
