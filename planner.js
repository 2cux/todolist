(() => {
  "use strict";

  // Canvas reactions use the same paper and inks as the form controls.
  const theme = getComputedStyle(document.documentElement);
  const color = (name) => theme.getPropertyValue(name).trim();
  Object.assign(window.SakugaFX.P, {
    fill: color("--surface"),
    shade: color("--sk-soft"),
    line: color("--accent-dark"),
    accent: color("--honey"),
    ink: color("--ink"),
    sfx: [color("--ink"), color("--paper")]
  });

  const PREFIX = "rixu.slot.v1/";
  const EDITED_PREFIX = "rixu.edited.v1/";
  const COMMENT_PREFIX = "rixu.comment.v1/";
  const commentTime = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const EVENING_HOUR = 20;
  const TIME_FORMAT = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const WEEKDAYS = "日一二三四五六";
  const byId = (id) => document.getElementById(id);
  const dialog = byId("slot-dialog");
  const form = byId("slot-form");
  const titleInput = byId("slot-title");
  const titleControl = titleInput.shadowRoot.querySelector('[part="input"]');
  titleControl.required = titleInput.hasAttribute("required");
  titleControl.maxLength = Number(titleInput.getAttribute("maxlength"));
  const startInput = byId("slot-start");
  const endInput = byId("slot-end");
  const pointChoice = byId("kind-point");
  const periodChoice = byId("kind-period");
  const list = byId("slot-list");
  let slotDays = new Map();
  let editedDates = new Set();
  let storageReady = false;
  const dayMenu = byId("day-menu");
  const dateTab = byId("day-menu-toggle");
  const calendar = createDayCalendar({ dateKey, localDate, addDays, fullDate, onSelect: selectDate });
  const saveButton = byId("save-slot");
  const copyButton = byId("copy-yesterday");
  const commentInput = byId("day-comment");
  const commentDrafts = new Map();
  let editor = null;
  let deletedSlot = null;
  let toastTimer;
  let displayedDate;
  const timeline = createDayTimeline({
    formatTime: timeFromMinutes,
    onSelect: (start, end = null) => openEditor(null, {
      start: timeFromMinutes(start), end: end === null ? null : timeFromMinutes(end)
    }),
    onReschedule: rescheduleSlot
  });

  function pad(number) {
    return String(number).padStart(2, "0");
  }

  function dateKey(date) {
    return [String(date.getFullYear()).padStart(4, "0"), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  }

  function localDate(key) {
    return new Date(key + "T12:00:00");
  }

  function addDays(key, count) {
    const date = localDate(key);
    date.setDate(date.getDate() + count);
    return dateKey(date);
  }

  function validDateKey(key) {
    return /^\d{4}-\d{2}-\d{2}$/.test(key) && key >= "0001-01-01" && dateKey(localDate(key)) === key;
  }

  function weekday(date) {
    return "星期" + WEEKDAYS[date.getDay()];
  }

  function fullDate(key) {
    const date = localDate(key);
    return date.getFullYear() + "年" + (date.getMonth() + 1) + "月" + date.getDate() + "日 " + weekday(date);
  }

  function minuteOfDay(time) {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  }

  function timeFromMinutes(total) {
    const minute = (total % 1440 + 1440) % 1440;
    return pad(Math.floor(minute / 60)) + ":" + pad(minute % 60);
  }


  function keyFor(slot) {
    return PREFIX + slot.date + "/" + slot.id;
  }

  function storageDate(key) {
    return key.startsWith(EDITED_PREFIX) ? key.slice(EDITED_PREFIX.length) : key.slice(PREFIX.length, PREFIX.length + 10);
  }

  function decodeSlot(key, raw) {
    if (!key || !key.startsWith(PREFIX) || !raw) return null;
    const parts = key.slice(PREFIX.length).split("/");
    if (parts.length !== 2 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0]) || !/^[\w-]+$/.test(parts[1])) return null;
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data.title !== "string" || !TIME_FORMAT.test(data.start)) return null;
      if (data.end !== null && (!TIME_FORMAT.test(data.end) || (data.start === data.end && data.start !== "00:00"))) return null;
      return {
        date: parts[0], id: parts[1], title: data.title, start: data.start, end: data.end,
        note: typeof data.note === "string" ? data.note : undefined, done: data.done === true
      };
    } catch {
      return null;
    }
  }

  function ensureDay(days, date) {
    if (!days.has(date)) days.set(date, { pending: new Map() });
    return days.get(date);
  }

  function storageReadFailed() {
    storageReady = false;
    showToast("无法读取本机保存的事件，请检查浏览器的存储权限。");
    return false;
  }

  function loadStorage(dates) {
    try {
      const loaded = new Map();
      const edited = new Set();
      for (const key of Object.keys(localStorage)) {
        const marker = key.startsWith(EDITED_PREFIX);
        if (!marker && !key.startsWith(PREFIX)) continue;
        const date = storageDate(key);
        if (dates && !dates.has(date)) continue;
        if (marker) edited.add(date);
        else ensureDay(loaded, date).pending.set(key, localStorage.getItem(key));
      }
      if (dates) {
        for (const date of dates) {
          if (loaded.has(date)) slotDays.set(date, loaded.get(date));
          else slotDays.delete(date);
          if (edited.has(date)) editedDates.add(date);
          else editedDates.delete(date);
        }
      } else {
        slotDays = loaded;
        editedDates = edited;
      }
      storageReady = true;
      return true;
    } catch {
      return storageReadFailed();
    }
  }

  function applyStorageChanges(keys, layoutDates) {
    if (!storageReady) return loadStorage();
    const changes = [];
    try {
      // Notifications can outlive a later edit or rollback. Read current values,
      // and finish every read before mutating the last successful snapshot.
      for (const key of keys) {
        if (!layoutDates?.has(storageDate(key))) changes.push([key, localStorage.getItem(key)]);
      }
    } catch {
      return storageReadFailed();
    }
    if (layoutDates && !loadStorage(layoutDates)) return false;
    for (const [key, raw] of changes) {
      const date = storageDate(key);
      if (key.startsWith(EDITED_PREFIX)) {
        if (raw === null) editedDates.delete(date);
        else editedDates.add(date);
        continue;
      }
      const day = ensureDay(slotDays, date);
      const records = day.pending ?? day.slots;
      const value = day.pending ? raw : decodeSlot(key, raw);
      if (value === null) records.delete(key);
      else records.set(key, value);
      if (!records.size) slotDays.delete(date);
    }
    return true;
  }

  // Keep a complete storage snapshot, but only decode a day when the planner uses it.
  function slotsOn(date) {
    const day = slotDays.get(date);
    if (!day?.pending) return day?.slots;
    const slots = new Map();
    for (const [key, raw] of day.pending) {
      const slot = decodeSlot(key, raw);
      if (slot) slots.set(key, slot);
    }
    slotDays.set(date, { slots });
    return slots;
  }

  function storedSlot(key) {
    return slotsOn(storageDate(key))?.get(key);
  }

  function wasEdited(date) {
    return editedDates.has(date) || Boolean(slotsOn(date)?.size);
  }

  function encodeSlot({ title, start, end, note, done }) {
    return JSON.stringify({ title, start, end, note, done });
  }

  function writeSlot(slot) {
    const key = keyFor(slot);
    localStorage.setItem(key, encodeSlot(slot));
    const day = slotsOn(slot.date);
    if (day) day.set(key, slot);
    else slotDays.set(slot.date, { slots: new Map([[key, slot]]) });
  }

  // Records have separate keys so edits to different time slots can coexist across tabs.
  function changeSlot(reference, change) {
    const key = keyFor(reference);
    try {
      const raw = localStorage.getItem(key);
      const current = decodeSlot(key, raw);
      const next = change(current);
      if (typeof next === "string") {
        loadStorage();
        render();
        return next;
      }
      if (next) {
        writeSlot(next);
      } else {
        // Free the event's storage before remembering the edit, even at quota.
        localStorage.removeItem(key);
        try {
          localStorage.setItem(EDITED_PREFIX + reference.date, "1");
        } catch (error) {
          if (raw !== null) localStorage.setItem(key, raw);
          throw error;
        }
        editedDates.add(reference.date);
        slotsOn(reference.date)?.delete(key);
      }
    } catch {
      loadStorage();
      render();
      return "浏览器未能保存。请检查本地存储权限或可用空间，然后重试。";
    }
    render();
    return "";
  }

  function segmentsFor(date) {
    const segments = [];
    // The card colour follows the event's identity, including on the second day of an overnight event.
    const relevant = [...yesterdaySlots(date), ...(slotsOn(date)?.values() || [])];
    relevant.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    let sourceDate;
    let order = 0;
    for (const slot of relevant) {
      if (sourceDate !== slot.date) { sourceDate = slot.date; order = 0; }
      const tone = order++ % 4;
      const dayOffset = slot.date === date ? 0 : -1440;
      const from = dayOffset + minuteOfDay(slot.start);
      if (slot.end === null) {
        if (slot.date === date) segments.push({ slot, key: keyFor(slot), tone, from, to: from, start: from, end: from });
        continue;
      }
      let to = dayOffset + minuteOfDay(slot.end);
      if (to <= from) to += 1440;
      if (to > 0) segments.push({ slot, key: keyFor(slot), tone, from, to, start: Math.max(0, from), end: Math.min(1440, to) });
    }
    return segments.sort((a, b) => a.start - b.start || b.end - a.end || a.slot.id.localeCompare(b.slot.id));
  }

  function defaultDate(now) {
    const today = dateKey(now);
    if (now.getHours() < EVENING_HOUR && segmentsFor(today).length) return today;
    return addDays(today, 1);
  }

  function clockPeriod(date) {
    return dateKey(date) + (date.getHours() < EVENING_HOUR ? "/day" : "/evening");
  }

  loadStorage();
  const openedAt = new Date();
  const lastViewed = history.state?.plannerDate;
  let followClock = !validDateKey(lastViewed);
  let selected = followClock ? defaultDate(openedAt) : lastViewed;
  let lastPeriod = clockPeriod(openedAt);

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function announce(message) {
    byId("announcer").textContent = message;
  }

  function selectDate(key) {
    if (!validDateKey(key)) return;
    selected = key;
    followClock = false;
    history.replaceState({ ...history.state, plannerDate: key }, "");
    render();
    calendar.showSelectedMonth();
    announce("已打开" + fullDate(key) + "的安排");
  }

  function updateCommentDraft() {
    const draft = commentInput.value;
    if (draft) commentDrafts.set(selected, draft);
    else commentDrafts.delete(selected);
    byId("save-comment").disabled = !draft.trim();
    byId("comment-error").hidden = true;
  }

  function commentPrefix() {
    return COMMENT_PREFIX + selected + "/";
  }

  function renderComments() {
    const records = [];
    const markedDates = new Set();
    const empty = byId("comment-empty");
    empty.textContent = "这一天还没有评论。";
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(COMMENT_PREFIX)) continue;
        const [day, stamp] = key.slice(COMMENT_PREFIX.length).split("/");
        if (day !== selected && markedDates.has(day)) continue;
        const savedAt = new Date(stamp);
        const text = localStorage.getItem(key);
        if (!text || !Number.isFinite(savedAt.getTime())) continue;
        markedDates.add(day);
        if (day === selected) records.push({ savedAt, text });
      }
    } catch {
      empty.textContent = "无法读取评论，请检查浏览器的存储权限。";
    }
    records.sort((a, b) => b.savedAt - a.savedAt);
    const rows = records.map(({ savedAt, text }) => {
      const row = element("li");
      const time = element("time", "", commentTime.format(savedAt));
      time.dateTime = savedAt.toISOString();
      row.append(time, element("p", "", text));
      return row;
    });
    byId("comment-list").replaceChildren(...rows);
    byId("comment-count").textContent = rows.length ? "（" + rows.length + " 条）" : "";
    empty.hidden = rows.length > 0;
    calendar.update(selected, markedDates);
  }

  function updateCurrent(row, slot, now) {
    if (slot.end === null) {
      const due = slot.date === dateKey(now) && minuteOfDay(slot.start) === now.getHours() * 60 + now.getMinutes();
      row.classList.toggle("is-current", due && !slot.done);
      return;
    }
    const endDate = slot.end <= slot.start ? addDays(slot.date, 1) : slot.date;
    const isCurrent = !slot.done && now >= new Date(slot.date + "T" + slot.start) && now < new Date(endDate + "T" + slot.end);
    row.classList.toggle("is-current", isCurrent);
  }

  function rowId(slot) {
    return "row-" + slot.date + "-" + slot.id;
  }

  function focusSlot(slot) {
    const row = byId(rowId(slot));
    if (row) timeline.reveal(row);
    (row?.querySelector(".slot-edit") || dateTab).focus({ preventScroll: true });
  }

  function buildRow(slot, range, now) {
    const row = element("li", "slot-row");
    row.id = rowId(slot);
    row.dataset.key = keyFor(slot);
    row.classList.toggle("is-done", slot.done);
    const isPoint = slot.end === null;
    row.classList.toggle("slot-point", isPoint);

    const edit = element("button", "slot-edit");
    edit.type = "button";
    edit.title = range + "　" + slot.title;
    edit.setAttribute("aria-label", (isPoint ? "编辑时间点 " : "编辑时段 ") + range + " " + slot.title);
    const heading = element("span", "slot-heading");
    const title = element("span", "slot-title", slot.title);
    const time = element("span", "slot-range", range);
    if (isPoint) heading.append(time, title);
    else heading.append(title, time);
    edit.append(heading);

    const add = element("button", "slot-add");
    add.type = "button";
    const addText = isPoint ? "同刻添加" : "同段添加";
    add.title = addText + "事件（" + range + "，" + slot.title + "）";
    add.setAttribute("aria-label", add.title);
    const plus = element("i", "icon icon-plus");
    plus.setAttribute("aria-hidden", "true");
    add.append(plus);
    row.append(edit, add);
    updateCurrent(row, slot, now);
    return row;
  }

  function yesterdaySlots(date) {
    const yesterday = addDays(date, -1);
    return Array.from(slotsOn(yesterday)?.values() || []);
  }

  function updateCopyButton() {
    const copied = copyButton.dataset.copied === selected;
    if (!copied) delete copyButton.dataset.copied;
    const edited = wasEdited(selected);
    const emptyYesterday = !edited && !slotsOn(addDays(selected, -1))?.size;
    copyButton.hidden = edited && !copied;
    copyButton.disabled = edited || emptyYesterday;
    copyButton.title = emptyYesterday ? "昨天没有可复制的事件" : "";
  }

  function render() {
    const segments = segmentsFor(selected);
    updateCopyButton();
    const now = new Date();
    const focused = document.activeElement;
    const focusedRow = focused.closest(".slot-row");
    let jumpMinute;
    if (displayedDate !== selected) {
      const date = byId("selected-date");
      date.dateTime = selected;
      date.textContent = fullDate(selected);
      byId("previous-day").disabled = selected === "0001-01-01";
      byId("next-day").disabled = selected === "9999-12-31";
      const tabDate = byId("tab-date");
      tabDate.dateTime = selected;
      const day = localDate(selected);
      tabDate.textContent = (day.getMonth() + 1) + "月" + day.getDate() + "日";
      commentInput.value = commentDrafts.get(selected) || "";
      updateCommentDraft();
      renderComments();
      byId("comment-list").scrollTop = 0;
      const clockMinute = now.getHours() * 60 + now.getMinutes();
      const next = selected === dateKey(now) && segments.find((segment) => segment.end > clockMinute || segment.start === clockMinute);
      jumpMinute = next ? Math.max(clockMinute, next.start) : (segments[0]?.start ?? 0);
      displayedDate = selected;
    }
    timeline.render(segments, (slot, range) => buildRow(slot, range, now), jumpMinute);
    if (focusedRow) {
      const control = focused.matches(".slot-add") ? ".slot-add" : ".slot-edit";
      const replacement = byId(focusedRow.id)?.querySelector(control) || dateTab;
      replacement.focus({ preventScroll: true });
    }
  }

  function setTimeHint() {
    endInput.setCustomValidity("");
    let hint = "";
    if (periodChoice.checked && startInput.value && endInput.value) {
      if (startInput.value === "00:00" && endInput.value === "00:00") hint = "从 00:00 至次日 00:00，共 24 小时。";
      else if (endInput.value < startInput.value) hint = "此时段结束于次日 " + endInput.value + "。";
    }
    const hintText = byId("time-hint");
    if (hint && hintText.textContent !== hint) hintText.textContent = hint;
    byId("hint-reveal").inert = !hint;
    if (hint) endInput.setAttribute("aria-describedby", hintText.id);
    else endInput.removeAttribute("aria-describedby");
  }

  function updateTimeFields() {
    const period = periodChoice.checked;
    byId("event-timing").dataset.kind = period ? "period" : "point";
    startInput.setAttribute("aria-label", period ? "开始时间" : "发生时间");
    byId("end-field").inert = !period;
    endInput.disabled = !period;
    endInput.required = period;
    updateSuggestedEnd();
  }

  function updateSuggestedEnd() {
    if (periodChoice.checked && editor?.suggestEnd) {
      endInput.value = startInput.value ? timeFromMinutes(minuteOfDay(startInput.value) + 30) : "";
    }
    setTimeHint();
  }

  function formError(message) {
    byId("form-error").textContent = message;
    byId("form-error").hidden = !message;
  }

  function nonce() {
    return globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  }

  function suggestedStart(date) {
    const last = segmentsFor(date).at(-1);
    return last && last.end < 1440 ? timeFromMinutes(last.end) : "09:00";
  }

  function openEditor(slot = null, range = null) {
    if (dialog.open) return;
    if (dayMenu.matches(":popover-open")) {
      dayMenu.hidePopover();
      dateTab.focus({ preventScroll: true });
    }
    const date = slot?.date || range?.date || selected;
    // Equal time ranges are ordered by ID. Keep new cards in creation order.
    const timing = slot || range;
    editor = { date, id: slot?.id || "slot-" + Date.now().toString(36) + "-" + nonce(), original: slot, suggestEnd: !timing?.end };
    byId("dialog-date").textContent = fullDate(date);
    byId("dialog-title").textContent = slot ? "编辑事件" : "添加事件";
    byId("delete-slot").hidden = !slot;
    titleInput.value = slot?.title || "";
    startInput.value = timing?.start ?? suggestedStart(date);
    endInput.value = timing?.end ?? "";
    (endInput.value ? periodChoice : pointChoice).checked = true;
    titleControl.setCustomValidity("");
    updateTimeFields();
    formError("");
    dialog.showModal();
    titleInput.focus({ preventScroll: true });
  }

  function editConflict(original, current) {
    if (!original) return current ? "该事件已存在，请重新打开编辑窗口。" : "";
    if (!current) return "这个事件已在另一页删除，请重新添加。";
    const fields = ["start", "end", "title"];
    return fields.some((field) => original[field] !== current[field]) ? "这个事件已在另一页修改，请重新打开后编辑。" : "";
  }

  function rescheduleSlot(slot, from, to) {
    const start = timeFromMinutes(from);
    const end = slot.end === null ? null : timeFromMinutes(to);
    const error = changeSlot(slot, (current) => {
      const conflict = editConflict(slot, current);
      return conflict || { ...current, start, end };
    });
    if (error) showToast(error);
    else announce(slot.title + "的时间已调整");
  }

  function showToast(message, undo = null) {
    clearTimeout(toastTimer);
    deletedSlot = undo;
    byId("toast-text").textContent = message;
    byId("undo-delete").hidden = !undo;
    byId("toast").hidden = false;
    toastTimer = setTimeout(() => {
      if (document.activeElement === byId("undo-delete")) dateTab.focus({ preventScroll: true });
      byId("toast").hidden = true;
      deletedSlot = null;
    }, undo ? 13000 : 5500);
  }

  function copyYesterday(date) {
    if (date !== selected || !loadStorage()) return;
    const sources = yesterdaySlots(date);
    if (wasEdited(date) || !sources.length) {
      render();
      return;
    }
    const copies = [];
    try {
      for (const source of sources) {
        // IDs are scoped to a date. Keeping the ID preserves the order of simultaneous events.
        const copy = { ...source, date, done: false };
        writeSlot(copy);
        copies.push(copy);
      }
    } catch (error) {
      for (const copy of copies) {
        const key = keyFor(copy);
        if (localStorage.getItem(key) === encodeSlot(copy)) localStorage.removeItem(key);
      }
      throw error;
    }

    copyButton.done();
    copyButton.dataset.copied = date;
    render();
    const first = copies.reduce((a, b) => a.start <= b.start ? a : b);
    focusSlot(first);
    if (!deletedSlot) byId("toast").hidden = true;
    announce("已复制昨天的 " + copies.length + " 个事件");
    window.SakugaFX.later(1100, () => {
      if (copyButton.dataset.copied !== date) return;
      delete copyButton.dataset.copied;
      updateCopyButton();
    });
  }

  copyButton.addEventListener("click", async () => {
    if (copyButton.hidden || copyButton.disabled) return;
    const date = selected;
    try {
      if (navigator.locks) await navigator.locks.request(EDITED_PREFIX + date, () => copyYesterday(date));
      else copyYesterday(date);
    } catch {
      loadStorage();
      render();
      showToast("未能复制昨天的事件，请检查浏览器的存储权限或可用空间后重试。");
    }
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!dialog.open || !editor || saveButton.disabled) return;
    const title = titleInput.value.trim();
    if (!title) {
      titleControl.setCustomValidity("请写下计划内容。");
      titleControl.reportValidity();
      return;
    }
    const end = pointChoice.checked ? null : endInput.value;
    if (startInput.value === end && end !== "00:00") {
      endInput.setCustomValidity("开始和结束时间需要不同。");
      endInput.reportValidity();
      return;
    }
    const { date, id, original } = editor;
    const error = changeSlot(editor, (current) => {
      const conflict = editConflict(original, current);
      if (conflict) return conflict;
      return { ...current, id, date, title, start: startInput.value, end, done: current?.done || false };
    });
    if (error) { formError(error); return; }
    saveButton.done();
    dialog.close();
    focusSlot(editor);
    announce(original ? "事件已更新" : "事件已添加");
  });

  byId("comment-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = commentInput.value.trim();
    if (!text) return;
    try {
      // Each submission has its own key, even when two tabs save to the same day.
      localStorage.setItem(commentPrefix() + new Date().toISOString() + "/" + nonce(), text);
    } catch {
      byId("comment-error").hidden = false;
      return;
    }
    commentInput.value = "";
    updateCommentDraft();
    renderComments();
    byId("comment-list").scrollTop = 0;
    commentInput.focus();
    announce("评论已保存到" + fullDate(selected));
  });

  byId("delete-slot").addEventListener("click", () => {
    if (!dialog.open || !editor?.original) return;
    let removed;
    const error = changeSlot(editor, (current) => {
      const conflict = editConflict(editor.original, current);
      if (conflict) return conflict;
      removed = current;
      return null;
    });
    if (error) { formError(error); return; }
    dialog.close();
    dateTab.focus({ preventScroll: true });
    showToast("已删除事件", removed);
  });

  byId("undo-delete").addEventListener("click", () => {
    if (!deletedSlot) return;
    const restore = deletedSlot;
    const error = changeSlot(restore, (current) => current || restore);
    if (error) { showToast(error, restore); return; }
    showToast("事件已恢复");
    focusSlot(restore);
  });

  list.addEventListener("click", (event) => {
    const row = event.target.closest(".slot-row");
    const slot = row && storedSlot(row.dataset.key);
    if (!slot) return;
    if (event.target.closest(".slot-add")) openEditor(null, slot);
    else openEditor(slot);
  });

  byId("add-slot").addEventListener("click", () => openEditor());
  byId("cancel-dialog").addEventListener("click", () => dialog.close());
  byId("close-dialog").addEventListener("click", () => dialog.close());

  // Keep the shared effects canvas in the same browser layer as the active control.
  function placeEffectsCanvas() {
    const canvas = document.querySelector("canvas.sakuga-fx");
    if (!canvas) return;
    const surface = dialog.open ? dialog : dayMenu.matches(":popover-open") ? dayMenu : document.body;
    if (canvas.parentElement !== surface) surface.append(canvas);
  }
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    editor = null;
    placeEffectsCanvas();
  });
  for (const surface of [dialog, dayMenu]) {
    surface.addEventListener("focusin", placeEffectsCanvas);
    surface.addEventListener("input", placeEffectsCanvas);
  }
  dialog.addEventListener("pointerdown", placeEffectsCanvas);
  dialog.addEventListener("click", placeEffectsCanvas);
  dayMenu.addEventListener("toggle", placeEffectsCanvas);
  titleInput.addEventListener("input", () => titleControl.setCustomValidity(""));
  commentInput.addEventListener("input", updateCommentDraft);
  commentInput.addEventListener("change", updateCommentDraft);
  for (const field of [titleInput, startInput, endInput, commentInput]) {
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      field.closest("form").requestSubmit();
    });
  }
  startInput.addEventListener("input", updateSuggestedEnd);
  endInput.addEventListener("input", () => {
    editor.suggestEnd = false;
    setTimeHint();
  });
  for (const choice of [pointChoice, periodChoice]) choice.addEventListener("change", updateTimeFields);

  byId("previous-day").addEventListener("click", () => selectDate(addDays(selected, -1)));
  byId("next-day").addEventListener("click", () => selectDate(addDays(selected, 1)));
  byId("today").addEventListener("click", () => selectDate(dateKey(new Date())));

  // Give consecutive storage notifications a short window to share one render.
  // Start the timer at the first key so continuous writes cannot postpone the update.
  let pendingStorageKeys = new Set();
  let storageTimer;
  function flushStorageChanges(layoutDates) {
    if (!pendingStorageKeys.size) return;
    clearTimeout(storageTimer);
    const keys = pendingStorageKeys;
    pendingStorageKeys = new Set();
    applyStorageChanges(keys, layoutDates);
    render();
  }

  function visibleLayoutDates(key, oldValue, newValue) {
    const marker = key.startsWith(EDITED_PREFIX);
    const date = storageDate(key);
    const previous = addDays(selected, -1);
    if (date !== selected && date !== previous) return;
    if (marker) {
      if (date !== selected || (oldValue === null) === (newValue === null)) return;
    } else {
      const before = decodeSlot(key, oldValue);
      const after = decodeSlot(key, newValue);
      if (before?.start === after?.start && before?.end === after?.end) return;
    }
    // The ruler keeps positions from the preceding layout. Take the two visible
    // days as storage exposes them at this notification, including overnight cards.
    return new Set([previous, selected]);
  }

  window.addEventListener("storage", ({ key, oldValue, newValue }) => {
    if (key === null) {
      clearTimeout(storageTimer);
      pendingStorageKeys.clear();
      renderComments();
      loadStorage();
      render();
    } else if (key.startsWith(COMMENT_PREFIX)) {
      renderComments();
    } else if (key.startsWith(PREFIX) || key.startsWith(EDITED_PREFIX)) {
      const schedule = !pendingStorageKeys.size;
      pendingStorageKeys.add(key);
      const dates = visibleLayoutDates(key, oldValue, newValue);
      if (dates) flushStorageChanges(dates);
      else if (schedule) storageTimer = setTimeout(flushStorageChanges, 1);
    }
  });

  function refreshClock() {
    flushStorageChanges();
    const now = new Date();
    const period = clockPeriod(now);
    if (period !== lastPeriod) {
      lastPeriod = period;
      if (followClock && !dialog.open && !dayMenu.matches(":popover-open") && !timeline.selecting && !commentInput.value) {
        selected = defaultDate(now);
      }
      render();
      return;
    }
    for (const row of list.children) {
      const slot = storedSlot(row.dataset.key);
      if (slot) updateCurrent(row, slot, now);
    }
  }

  window.addEventListener("focus", refreshClock);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshClock(); });
  setInterval(refreshClock, 30000);
  new ResizeObserver(render).observe(byId("timeline-scroll"), { box: "border-box" });
  render();
})();
