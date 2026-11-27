"use strict";

function createDayTimeline({ formatTime, onSelect, onReschedule }) {
  const DAY = 1440;
  const STEP = 30;
  const MIN_STEP_HEIGHT = 12;
  const MIN_CARD_HEIGHT = 64;
  const POINT_HEIGHT = 38;
  const scroll = document.getElementById("timeline-scroll");
  const grid = document.getElementById("time-grid");
  const ticks = document.getElementById("time-cells");
  const cards = document.getElementById("slot-list");
  const fades = document.getElementById("slot-fades");
  const preview = document.getElementById("range-preview");
  const endMarker = document.getElementById("timeline-end");
  const readout = document.getElementById("ruler-readout");
  const [outgoing, incoming] = readout.children;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const textMotion = { duration: 200, easing: "ease-out" };
  const cells = [];
  const bookingCounts = [];
  let positions = [];
  let placements = new Map();
  let rulerHeight = -1;
  let tabIndex = 0;
  let hover = null;
  let readoutMinute = null;
  let drag = null;
  let frame = 0;
  let ignoreClick = false;

  function label(minute) {
    return minute === DAY ? "24:00" : formatTime(minute);
  }

  function rangeLabel(from, to) {
    if (from === to) return label(from);
    return (from < 0 ? "前一天 " : "") + label(from) + " – " + (to > DAY ? "次日 " : "") + label(to);
  }

  for (let minute = 0; minute < DAY; minute += STEP) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = minute % 60 ? "time-cell half-hour" : "time-cell";
    cell.dataset.minute = minute;
    cell.tabIndex = minute === 0 ? 0 : -1;
    const time = document.createElement("span");
    time.className = "tick-label";
    const ink = document.createElement("span");
    ink.className = "tick-text";
    ink.textContent = label(minute);
    time.append(ink);
    const space = document.createElement("span");
    space.className = "tick-space";
    space.setAttribute("aria-hidden", "true");
    cell.append(time, space);
    cells.push(cell);
    ticks.append(cell);
  }

  // Reserve readable rows and cards first, then spread any spare viewport
  // height across the day. Selection and appointments use the same offsets.
  function measureTimes(segments, pointCounts) {
    const marks = new Set();
    const endings = new Map();
    for (let minute = 0; minute <= DAY; minute += STEP) marks.add(minute);
    for (const { start, end } of segments) {
      marks.add(start);
      marks.add(end);
      if (end > start) endings.set(end, Math.max(endings.get(end) ?? 0, start));
    }
    const offsets = new Map();
    let previous = 0;
    let y = 0;
    let below = 0;
    for (const minute of Array.from(marks).sort((a, b) => a - b)) {
      const points = pointCounts.get(minute) || 0;
      // Centre the first label on its minute. Further labels share that pin.
      y = Math.max(y + (minute - previous) * MIN_STEP_HEIGHT / STEP, below + (points ? POINT_HEIGHT / 2 : 0));
      if (endings.has(minute)) y = Math.max(y, offsets.get(endings.get(minute)) + MIN_CARD_HEIGHT);
      offsets.set(minute, y);
      below = points ? y + (points - .5) * POINT_HEIGHT : y;
      previous = minute;
    }
    const spareHeight = Math.max(0, scroll.clientHeight - endMarker.offsetHeight - y);
    const minutes = [];
    previous = 0;
    for (const [minute, offset] of offsets) {
      minutes[minute] = Math.round(offset + spareHeight * minute / DAY);
      // Short cards stretch the scale. Interpolate between actual layout marks.
      for (let m = previous + 1; m < minute; m++) {
        minutes[m] = minutes[previous] + (minutes[minute] - minutes[previous]) * (m - previous) / (minute - previous);
      }
      previous = minute;
    }
    return minutes;
  }

  function sameRange(segment) {
    const previous = placements.get(segment.key)?.segment;
    return previous?.start === segment.start && previous.end === segment.end;
  }

  function pointsFit(scale, pointCounts) {
    let bottom = 0;
    for (const [minute, count] of pointCounts) {
      const top = scale[minute] - POINT_HEIGHT / 2;
      if (top < bottom) return false;
      bottom = top + count * POINT_HEIGHT;
    }
    return bottom <= scale[DAY];
  }

  function layoutTimes(segments, pointCounts, newDay) {
    const height = scroll.clientHeight - endMarker.offsetHeight;
    const sameCards = !newDay && height === rulerHeight && segments.length === placements.size &&
      segments.every((segment) => placements.has(segment.key));
    rulerHeight = height;
    if (!sameCards || !pointsFit(positions, pointCounts)) return measureTimes(segments, pointCounts);
    const fitsRuler = segments.every((segment) => segment.slot.end === null || sameRange(segment) ||
      positions[segment.end] - positions[segment.start] >= MIN_CARD_HEIGHT);
    if (fitsRuler) return positions;

    // A newly shortened card may need more room. Fit the new ruler between the
    // original endpoints of every stationary card so none of those cards shift or stretch.
    const measured = measureTimes(segments, pointCounts);
    const peers = segments.filter(sameRange);
    if (!peers.length) return measured;
    const fixed = new Set([0, DAY]);
    for (const segment of peers) {
      fixed.add(segment.start);
      fixed.add(segment.end);
    }
    const result = [0];
    let first = 0;
    for (const last of [...fixed].sort((a, b) => a - b)) {
      const span = measured[last] - measured[first];
      for (let m = first + 1; m < last; m++) {
        const fraction = span ? (measured[m] - measured[first]) / span : (m - first) / (last - first);
        result[m] = positions[first] + fraction * (positions[last] - positions[first]);
      }
      result[last] = positions[last];
      first = last;
    }
    return pointsFit(result, pointCounts) ? result : measured;
  }

  function timeAt(y) {
    if (y <= positions[0]) return 0;
    if (y >= positions[DAY]) return DAY;
    let low = 0;
    let high = DAY;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (positions[mid] < y) low = mid + 1;
      else high = mid;
    }
    if (positions[low] === y) return low;
    return low - 1 + (y - positions[low - 1]) / (positions[low] - positions[low - 1]);
  }

  function minuteAt(y) {
    return Math.round(timeAt(y));
  }

  function cardBounds(segment, pointIndex) {
    const start = positions[segment.start];
    if (segment.slot.end === null) {
      const top = start + (pointIndex - .5) * POINT_HEIGHT;
      return { top, bottom: top + POINT_HEIGHT };
    }
    const height = Math.max(MIN_CARD_HEIGHT, positions[segment.end] - start);
    const top = Math.min(start, positions[DAY] - height);
    return { top, bottom: top + height };
  }

  function positionCard(card, top, bottom) {
    const point = card.classList.contains("slot-point");
    card.style.top = (point ? top : top + 2) + "px";
    card.style.height = Math.max(1, bottom - top - (point ? 0 : 7)) + "px";
  }

  function overlaps(a, b) {
    return a.start < b.end && b.start < a.end;
  }

  function fitsLane(lane, item) {
    return !lane?.some((other) => overlaps(other, item));
  }

  // Reserve stationary cards' columns first. Time order determines overlap,
  // but moving a start or end past its neighbour must not exchange their columns.
  function assignLanes(group) {
    const periods = group.filter((item) => item.segment.slot.end !== null);
    periods.sort((a, b) => Number(sameRange(b.segment)) - Number(sameRange(a.segment)) ||
      a.segment.key.localeCompare(b.segment.key));
    const lanes = [];
    for (const item of periods) {
      let lane = placements.get(item.segment.key)?.preferredLane ?? 0;
      if (!fitsLane(lanes[lane], item)) {
        lane = 0;
        while (!fitsLane(lanes[lane], item)) lane++;
      }
      item.preferredLane = lane;
      (lanes[lane] ??= []).push(item);
    }
    const occupied = lanes.filter(Boolean);
    occupied.forEach((items, lane) => {
      for (const item of items) {
        item.lane = lane;
        item.count = occupied.length;
      }
    });
    if (periods.length === group.length) return occupied.length;
    // Pins share one column by the ruler, only where their labels need it.
    const columns = occupied.length + 1;
    const pointColumn = periods.length ? "min(" + 100 / columns + "%, 16rem)" : "100%";
    for (const item of group) item.pointColumn = pointColumn;
    return columns;
  }

  function measureCard(segment, pointIndex) {
    const { top, bottom } = cardBounds(segment, pointIndex);
    if (segment.slot.end === null) return { segment, pointIndex, top, bottom, start: top, end: bottom };
    // Include the painted bounds of a minimum-height card in hit-area packing.
    const start = Math.min(positions[segment.start], top + 2);
    const end = Math.max(positions[segment.end], bottom - 5);
    return { segment, top, bottom, start, end };
  }

  function packColumns(items) {
    const ordered = items.slice().sort((a, b) => a.start - b.start);
    let maxLanes = 1;
    let index = 0;
    while (index < ordered.length) {
      const first = index;
      let groupEnd = ordered[index].end;
      while (index < ordered.length && ordered[index].start < groupEnd) {
        groupEnd = Math.max(groupEnd, ordered[index++].end);
      }
      maxLanes = Math.max(maxLanes, assignLanes(ordered.slice(first, index)));
    }
    return maxLanes;
  }

  function setColumn(card, { segment, lane, count, pointColumn }) {
    card.style.setProperty("--point-column", pointColumn || "");
    if (segment.slot.end !== null) {
      card.style.setProperty("--lane-left", lane / count);
      card.style.setProperty("--lane-right", (count - lane - 1) / count);
    }
  }

  function visibleCardFrames() {
    const frames = new Map();
    for (const row of cards.children) {
      const { left, right, top, height, opacity } = getComputedStyle(row);
      frames.set(row.dataset.key, { row, style: { left, right, top, height, opacity } });
    }
    for (const row of fades.children) {
      const current = frames.get(row.dataset.key);
      if (current) current.fading = { row, opacity: getComputedStyle(row).opacity };
    }
    return frames;
  }

  function removeFadedRow(event) {
    if (event.animationName === "slot-depart") event.target.remove();
  }
  fades.addEventListener("animationend", removeFadedRow);
  fades.addEventListener("animationcancel", removeFadedRow);

  function placeCards(entries, buildCard, frames) {
    const items = entries.map(({ segment, pointIndex }) => measureCard(segment, pointIndex));
    const maxLanes = packColumns(items);
    placements = new Map(items.map((item) => [item.segment.key, item]));
    const fragment = document.createDocumentFragment();
    const retiring = [];
    for (const item of items) {
      const { segment, pointIndex, top, bottom } = item;
      const card = buildCard(segment.slot, rangeLabel(segment.from, segment.to));
      item.card = card;
      setColumn(card, item);
      if (segment.slot.end === null) {
        card.classList.toggle("point-continuation", pointIndex > 0);
      } else {
        for (const edge of ["start", "end"]) {
          if (segment[edge] !== (edge === "start" ? segment.from : segment.to)) continue;
          const handle = document.createElement("span");
          handle.className = "slot-edge";
          handle.dataset.edge = edge;
          handle.setAttribute("aria-hidden", "true");
          card.append(handle);
        }
      }
      card.dataset.tone = segment.tone;
      const previous = frames?.get(segment.key);
      if (previous) {
        Object.assign(card.style, previous.style);
        if (previous.row.classList.contains("slot-point") !== (segment.slot.end === null)) {
          retiring.push(previous);
          card.classList.add("is-converting");
          card.style.opacity = previous.fading?.opacity ?? "0";
        }
      } else {
        positionCard(card, top, bottom);
        if (frames?.size) card.style.opacity = "0";
      }
      fragment.append(card);
    }
    grid.style.setProperty("--lane-count", maxLanes);
    cards.replaceChildren(fragment);
    for (const { row, style, fading } of retiring) {
      fading?.row.remove();
      row.removeAttribute("id");
      Object.assign(row.style, style);
      fades.append(row);
    }
    if (!frames?.size) return;
    // Establish all surviving cards' visible frames in one layout pass. CSS can
    // then continue toward the saved layout even if a preview was mid-transition.
    void cards.offsetWidth;
    for (const { card, segment, top, bottom } of items) {
      card.style.removeProperty("opacity");
      if (!frames.has(segment.key)) continue;
      card.style.removeProperty("left");
      card.style.removeProperty("right");
      positionCard(card, top, bottom);
    }
  }

  function setTabStop(index) {
    cells[tabIndex].tabIndex = -1;
    tabIndex = index;
    cells[index].tabIndex = 0;
  }

  function indexAt(y) {
    const next = cells.findIndex((_, index) => positions[(index + 1) * STEP] > y);
    return next < 0 ? cells.length - 1 : next;
  }

  function syncTabStop() {
    if (!ticks.contains(document.activeElement)) setTabStop(indexAt(scroll.scrollTop + 1));
  }

  function render(segments, buildCard, jumpMinute) {
    const frames = jumpMinute === undefined && !reducedMotion.matches ? visibleCardFrames() : null;
    if (!frames) fades.replaceChildren();
    if (jumpMinute !== undefined || drag?.segment) {
      endDrag(true);
      clearReadout();
    }
    if (jumpMinute !== undefined) placements.clear();
    const pointCounts = new Map();
    const entries = segments.map((segment) => {
      const pointIndex = pointCounts.get(segment.start) || 0;
      if (segment.slot.end === null) pointCounts.set(segment.start, pointIndex + 1);
      return { segment, pointIndex };
    });
    positions = layoutTimes(segments, pointCounts, jumpMinute !== undefined);
    ticks.style.paddingTop = positions[0] + "px";
    grid.style.setProperty("--ruler-line", parseFloat(getComputedStyle(readout).lineHeight));
    cells.forEach((cell, index) => {
      const start = index * STEP;
      const end = start + STEP;
      const count = segments.filter((segment) => segment.slot.end !== null && segment.start < end && segment.end > start).length;
      bookingCounts[index] = count;
      const height = positions[end] - positions[start];
      cell.classList.toggle("has-plan", count > 0);
      cell.classList.toggle("compact", start % 60 !== 0 && height < 20);
      cell.style.height = height + "px";
      cell.style.setProperty("--tick-y", positions[start]);
      const action = "在 " + label(start) + " 添加时间点，拖动可选择时段";
      cell.title = count ? action + "（已有 " + count + " 个时段）" : action;
      cell.setAttribute("aria-label", cell.title);
    });
    endMarker.style.setProperty("--tick-y", positions[DAY]);
    placeCards(entries, buildCard, frames);
    if (jumpMinute !== undefined) {
      scroll.scrollLeft = 0;
      const tick = positions[Math.floor(jumpMinute / STEP) * STEP];
      scroll.scrollTop = pointCounts.has(jumpMinute) ? Math.min(tick, positions[jumpMinute] - POINT_HEIGHT / 2) : tick;
    }
    syncTabStop();
    if (drag?.active) paintDrag();
    else if (hover) paintHover();
    else if (grid.classList.contains("show-readout")) showReadout(readoutMinute);
  }

  function scrollToCard(card) {
    const rect = card.getBoundingClientRect();
    const view = scroll.getBoundingClientRect();
    const minimumVisible = Math.min(32, rect.height);
    if (rect.bottom < view.top + minimumVisible || rect.top > view.top + scroll.clientHeight - minimumVisible) {
      scroll.scrollTop += rect.top - view.top - 8;
    }
    const gutterRight = view.left + cells[0].firstElementChild.offsetWidth;
    if (rect.left < gutterRight || rect.right > view.left + scroll.clientWidth) {
      scroll.scrollLeft += rect.left - gutterRight - 4;
    }
  }

  function reveal(card) {
    scrollToCard(card);
    // A confirmed edit can move the focused card to a different time or column.
    const movement = [...card.getAnimations(), ...grid.getAnimations()].filter((animation) =>
      ["top", "height", "left", "right", "min-width"].includes(animation.transitionProperty));
    if (!movement.length) return;
    function followCard() {
      if (!card.contains(document.activeElement)) return;
      scrollToCard(card);
      if (movement.some((animation) => animation.playState === "running")) requestAnimationFrame(followCard);
    }
    requestAnimationFrame(followCard);
  }

  function textFrame(node) {
    const style = getComputedStyle(node);
    return { opacity: Number(style.opacity), transform: style.transform };
  }

  function changeReadoutText(value, animate) {
    if (animate && incoming.textContent) {
      // Keep the more visible word as the outgoing layer when a crossfade is interrupted.
      const current = textFrame(incoming);
      const returning = outgoing.textContent === value && outgoing.getAnimations().length > 0;
      const stillEntering = !returning && current.opacity < .5;
      const oldFrame = stillEntering ? textFrame(outgoing) : current;
      let newFrame = { opacity: 1 - current.opacity, transform: "translateY(0.3em)" };
      if (returning) newFrame = textFrame(outgoing);
      else if (stillEntering) newFrame = current;
      if (!stillEntering) outgoing.textContent = incoming.textContent;
      for (const animation of readout.getAnimations({ subtree: true })) animation.cancel();
      outgoing.animate([oldFrame, { opacity: 0, transform: "translateY(-0.3em)" }], textMotion);
      incoming.animate([newFrame, { opacity: 1, transform: "translateY(0)" }], textMotion);
    }
    incoming.textContent = value;
  }

  function showReadout(minute) {
    const target = String(positions[minute]);
    const visible = grid.classList.contains("show-readout");
    if (visible && readoutMinute === minute && grid.style.getPropertyValue("--readout-y") === target) return;
    const firstFrame = !visible && Number(getComputedStyle(readout).opacity) === 0;
    if (readoutMinute !== minute) changeReadoutText(label(minute), !firstFrame && !reducedMotion.matches);
    readoutMinute = minute;
    grid.classList.toggle("snap-readout", firstFrame);
    grid.style.setProperty("--readout-y", target);
    grid.classList.add("show-readout");
  }

  function clearReadout() {
    hover = null;
    grid.classList.remove("show-readout");
  }

  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) {
      fades.replaceChildren();
      for (const animation of readout.getAnimations({ subtree: true })) animation.cancel();
    }
  });

  function insideTimeline(x, y) {
    const view = scroll.getBoundingClientRect();
    return x >= view.left && x < view.left + scroll.clientWidth && y >= view.top && y < view.top + scroll.clientHeight;
  }

  function paintHover() {
    if (!insideTimeline(hover.x, hover.y)) { clearReadout(); return; }
    const point = document.elementFromPoint(hover.x, hover.y)?.closest(".slot-point");
    if (point) { showReadout(placements.get(point.dataset.key).segment.start); return; }
    const y = hover.y - grid.getBoundingClientRect().top;
    showReadout(y >= positions[DAY] ? DAY : indexAt(y) * STEP);
  }

  function paintSelection(y) {
    const endIndex = indexAt(y - (drag.y > drag.originY ? .25 : 0));
    const first = Math.min(drag.anchor, endIndex);
    const last = Math.max(drag.anchor, endIndex);
    drag.start = first * STEP;
    drag.end = (last + 1) * STEP;
    preview.style.top = positions[drag.start] + "px";
    preview.style.height = positions[drag.end] - positions[drag.start] + "px";
    preview.firstElementChild.textContent = label(drag.start) + " – " + label(drag.end);
    preview.hidden = false;
    cells.forEach((cell, index) => cell.classList.toggle("in-range", index >= first && index <= last));
    return endIndex < drag.anchor ? drag.start : drag.end;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(value, max));
  }

  function previewBookings(segment, from, to) {
    if (segment.slot.end === null) return;
    cells.forEach((cell, index) => {
      const start = index * STEP;
      const end = start + STEP;
      const wasHere = segment.start < end && segment.end > start;
      const nowHere = from < end && to > start;
      cell.classList.toggle("has-plan", nowHere || bookingCounts[index] > Number(wasHere));
    });
  }

  function previewColumns() {
    const { segment, placement, start, end, originalItems } = drag;
    const previewSegment = { ...segment, start: Math.max(0, start), end: Math.min(DAY, end) };
    const moving = measureCard(previewSegment, start === segment.from ? placement.pointIndex : 0);
    const previous = drag.footprint || placement;
    drag.footprint = moving;

    // While the same cards intersect, only the grabbed card's vertical bounds change.
    if (!originalItems.some((peer) => peer !== placement && overlaps(previous, peer) !== overlaps(moving, peer))) return;
    const items = originalItems.map((peer) => peer === placement ? moving : { ...peer, pointColumn: undefined });
    grid.style.setProperty("--lane-count", packColumns(items));
    for (const item of items) setColumn(placements.get(item.segment.key).card, item);
    drag.columnsChanged = true;
  }

  function pointMinuteAt(y) {
    // The branch below a shared pin belongs to the same minute as its head.
    for (const item of placements.values()) {
      if (item.pointIndex > 0 && y >= positions[item.segment.start] && y < item.bottom) return item.segment.start;
    }
    return clamp(minuteAt(y), 0, DAY - 1);
  }

  function paintSlotDrag(y) {
    const { from, to } = drag.segment;
    if (drag.segment.slot.end === null) {
      drag.start = pointMinuteAt(y - drag.edgeOffset);
      drag.end = drag.start;
      const top = drag.start === from ? drag.bounds.top : positions[drag.start] - POINT_HEIGHT / 2;
      drag.row.style.top = clamp(top, 0, positions[DAY] - POINT_HEIGHT) + "px";
      drag.range.textContent = label(drag.start);
      return drag.start;
    }
    const minute = minuteAt(y > 0 && y < positions[DAY] ? y - drag.edgeOffset : y);
    let time = minute;
    if (drag.mode === "start") {
      drag.start = clamp(minute, to > DAY ? to - DAY + 1 : 0, Math.min(DAY - 1, to - 1));
      time = drag.start;
    } else if (drag.mode === "end") {
      drag.end = clamp(minute, Math.max(1, from + 1), from < 0 ? from + DAY - 1 : DAY);
      time = drag.end;
    } else {
      // Keep the record on its original start date and the grabbed segment visible.
      const duration = to - from;
      const delta = minute - drag.grabMinute;
      const earliest = from < 0 ? 1 - duration : 0;
      const latest = from < 0 ? -1 : (to > DAY ? DAY - 1 : DAY - duration);
      drag.start = clamp(from + delta, earliest, latest);
      drag.end = drag.start + duration;
    }
    if (drag.mode === "move") {
      // Float the card at its grabbed height while the minute scale is frozen.
      const grabbedTime = clamp(drag.grabMinute + drag.start - from, 0, DAY);
      const top = positions[grabbedTime] - drag.grabOffset;
      drag.row.style.top = clamp(top, 2, positions[DAY] - drag.cardHeight - 5) + "px";
    } else {
      const top = drag.mode === "start" ? Math.max(0, positions[drag.start] + drag.edgeOffset) : drag.bounds.top;
      const bottom = drag.mode === "end" ? Math.min(positions[DAY], positions[drag.end] + drag.edgeOffset) : drag.bounds.bottom;
      positionCard(drag.row, top, bottom);
    }
    const text = rangeLabel(drag.start, drag.end);
    if (drag.range.textContent !== text) {
      drag.range.textContent = text;
      previewBookings(drag.segment, drag.start, drag.end);
    }
    return time;
  }

  function paintDrag() {
    if (!drag?.active) return;
    const y = drag.y - grid.getBoundingClientRect().top;
    const { start, end } = drag;
    const time = drag.segment ? paintSlotDrag(y) : paintSelection(y);
    if (drag.segment && (drag.start !== start || drag.end !== end)) previewColumns();
    if (insideTimeline(drag.x, drag.y)) showReadout(time);
    else clearReadout();
  }

  function autoScroll() {
    frame = 0;
    if (!drag?.active) return;
    const view = scroll.getBoundingClientRect();
    const top = Math.max(0, view.top) + 28;
    const bottom = Math.min(window.innerHeight, view.bottom) - 28;
    const distance = drag.y < top ? drag.y - top : Math.max(0, drag.y - bottom);
    const before = scroll.scrollTop;
    scroll.scrollTop += Math.sign(distance) * Math.min(16, Math.ceil(Math.abs(distance) / 3));
    if (scroll.scrollTop !== before) {
      paintDrag();
      frame = requestAnimationFrame(autoScroll);
    }
  }

  function endDrag(suppressClick = false, keepPreview = false) {
    cancelAnimationFrame(frame);
    frame = 0;
    const previous = drag;
    drag = null;
    if (!previous) return;
    if (suppressClick) ignoreClick = true;
    if (previous.control.hasPointerCapture(previous.id)) previous.control.releasePointerCapture(previous.id);
    if (previous.segment && previous.active) {
      previous.row.classList.remove("is-dragging");
      if (keepPreview) return;
      if (previous.columnsChanged) {
        grid.style.setProperty("--lane-count", previous.originalColumnCount);
        for (const item of placements.values()) setColumn(item.card, item);
      }
      const { from, to } = previous.segment;
      positionCard(previous.row, previous.placement.top, previous.placement.bottom);
      previous.range.textContent = rangeLabel(from, to);
      previewBookings(previous.segment, from, to);
    } else if (previous.active) {
      preview.hidden = true;
      for (const cell of cells) cell.classList.remove("in-range");
    }
  }

  grid.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    ignoreClick = false;
    if (event.target.closest(".slot-tools")) return;
    const row = event.target.closest(".slot-row");
    const placement = row && placements.get(row.dataset.key);
    const control = row ? row.querySelector(".slot-edit") : event.target.closest(".time-cell");
    if (!control || (row && !placement)) return;
    // Touch can scroll the empty grid. The ruler and appointment body are drag surfaces.
    if (!row && event.pointerType === "touch" && !event.target.closest(".tick-label")) return;
    hover = null;
    drag = { control, id: event.pointerId, originY: event.clientY, x: event.clientX, y: event.clientY, active: false };
    if (placement) {
      const { segment } = placement;
      const rect = row.getBoundingClientRect();
      const point = segment.slot.end === null;
      const top = parseFloat(getComputedStyle(row).top) - (point ? 0 : 2);
      const bottom = top + rect.height + (point ? 0 : 7);
      const mode = event.target.closest(".slot-edge")?.dataset.edge || "move";
      let edgeOffset = 0;
      if (mode === "start") edgeOffset = top - positions[segment.start];
      if (mode === "end") edgeOffset = bottom - positions[segment.end];
      if (point) edgeOffset = event.clientY - rect.top - POINT_HEIGHT / 2;
      Object.assign(drag, {
        row, segment, mode, placement, bounds: { top, bottom }, edgeOffset,
        originalItems: [...placements.values()],
        originalColumnCount: grid.style.getPropertyValue("--lane-count"),
        range: row.querySelector(".slot-range"), start: segment.from, end: segment.to,
        grabOffset: event.clientY - rect.top, cardHeight: rect.height,
        grabMinute: minuteAt(event.clientY - grid.getBoundingClientRect().top)
      });
    } else {
      drag.anchor = Number(control.dataset.minute) / STEP;
    }
    control.setPointerCapture(event.pointerId);
  });
  grid.addEventListener("pointermove", (event) => {
    if (!drag) {
      if (event.isPrimary && event.pointerType !== "touch" && !event.buttons) {
        hover = { x: event.clientX, y: event.clientY };
        paintHover();
      }
      return;
    }
    if (event.pointerId !== drag.id) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active && Math.abs(drag.y - drag.originY) < 5) {
      if (!insideTimeline(drag.x, drag.y)) clearReadout();
      return;
    }
    if (!drag.active) {
      drag.active = true;
      if (drag.row) {
        drag.row.classList.add("is-dragging");
        if (drag.mode === "move") drag.row.style.height = drag.cardHeight + "px";
      }
    }
    paintDrag();
    if (!frame) frame = requestAnimationFrame(autoScroll);
  });
  grid.addEventListener("pointerup", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    paintDrag();
    const { active, segment, start, end } = drag;
    const changed = active && segment && (start !== segment.from || end !== segment.to);
    endDrag(active, changed);
    const canHover = event.pointerType !== "touch" && insideTimeline(event.clientX, event.clientY);
    if (!canHover) clearReadout();
    if (!active) return;
    if (!segment) {
      clearReadout();
      onSelect(start, end);
    } else {
      if (changed) onReschedule(segment.slot, start, end);
      if (canHover) hover = { x: event.clientX, y: event.clientY };
    }
  });
  function onPointerInterrupted(event) {
    if (drag?.id === event.pointerId) { endDrag(true); clearReadout(); }
  }
  grid.addEventListener("pointercancel", onPointerInterrupted);
  grid.addEventListener("lostpointercapture", onPointerInterrupted);
  grid.addEventListener("pointerleave", clearReadout);
  window.addEventListener("blur", () => { endDrag(true); clearReadout(); });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drag) { endDrag(true); clearReadout(); }
  });

  // A finished drag can still synthesize a click on the edit button.
  grid.addEventListener("click", (event) => {
    if (ignoreClick && event.detail !== 0) {
      ignoreClick = false;
      event.preventDefault();
      event.stopPropagation();
    } else {
      clearReadout();
    }
  }, true);
  ticks.addEventListener("click", (event) => {
    const cell = event.target.closest(".time-cell");
    if (!cell) return;
    const minute = Number(cell.dataset.minute);
    setTabStop(minute / STEP);
    onSelect(minute);
  });
  ticks.addEventListener("keydown", (event) => {
    const cell = event.target.closest(".time-cell");
    if (!cell) return;
    const current = Number(cell.dataset.minute) / STEP;
    const targets = { ArrowUp: current - 1, ArrowDown: current + 1, Home: 0, End: cells.length - 1 };
    if (!(event.key in targets)) return;
    event.preventDefault();
    const target = Math.max(0, Math.min(cells.length - 1, targets[event.key]));
    setTabStop(target);
    cells[target].focus();
  });
  scroll.addEventListener("scroll", () => {
    syncTabStop();
    if (drag?.active) paintDrag();
    else if (hover) paintHover();
  }, { passive: true });

  return { render, reveal, get selecting() { return Boolean(drag); } };
}
