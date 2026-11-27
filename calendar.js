function createDayCalendar({ dateKey, localDate, addDays, fullDate, onSelect }) {
  const menu = document.getElementById("day-menu");
  const grid = document.getElementById("calendar-days");
  const monthInput = document.getElementById("calendar-month");
  const previous = document.getElementById("previous-month");
  const next = document.getElementById("next-month");
  const comments = menu.querySelector(".day-comments");
  let selected = "";
  let month = "";
  let markedDates = new Set();

  function validMonth(value) {
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= monthInput.min && value <= monthInput.max;
  }

  function draw(focusDate) {
    const first = localDate(month + "-01");
    const last = new Date(first);
    last.setMonth(last.getMonth() + 1, 0);
    const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.date : "";
    const tabDate = [focusDate, focused, selected].find(key => key?.startsWith(month + "-")) || month + "-01";
    const today = dateKey(new Date());
    const days = document.createDocumentFragment();
    for (let day = 1; day <= last.getDate(); day++) {
      const key = month + "-" + String(day).padStart(2, "0");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-day";
      button.dataset.date = key;
      button.textContent = day;
      button.tabIndex = key === tabDate ? 0 : -1;
      button.setAttribute("aria-pressed", String(key === selected));
      button.setAttribute("aria-label", fullDate(key) + (markedDates.has(key) ? "，有评论" : ""));
      button.classList.toggle("has-comments", markedDates.has(key));
      if (key === today) button.setAttribute("aria-current", "date");
      if (day === 1) button.style.gridColumnStart = (first.getDay() + 6) % 7 + 1;
      days.append(button);
    }
    grid.replaceChildren(days);
    monthInput.value = month;
    previous.disabled = month === monthInput.min;
    next.disabled = month === monthInput.max;
    if (focused || focusDate) grid.querySelector('[tabindex="0"]').focus({ preventScroll: true });
  }

  function showMonth(value, focusDate) {
    if (validMonth(value)) {
      month = value;
      draw(focusDate);
    } else {
      monthInput.value = month;
    }
  }

  function stepMonth(offset) {
    const first = localDate(month + "-01");
    first.setMonth(first.getMonth() + offset);
    showMonth(dateKey(first).slice(0, 7));
  }

  previous.addEventListener("click", () => stepMonth(-1));
  next.addEventListener("click", () => stepMonth(1));
  monthInput.addEventListener("change", () => showMonth(monthInput.value));
  grid.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-date]");
    if (!button) return;
    comments.open = true;
    onSelect(button.dataset.date);
    if (event.detail) {
      const firstComment = comments.querySelector(".comment-list li, .comment-empty:not([hidden])");
      firstComment?.scrollIntoView({ block: "nearest" });
    }
  });
  grid.addEventListener("keydown", (event) => {
    const key = event.target.dataset.date;
    if (!key) return;
    const weekday = (localDate(key).getDay() + 6) % 7;
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -weekday, End: 6 - weekday };
    if (!Object.hasOwn(offsets, event.key)) return;
    event.preventDefault();
    const target = addDays(key, offsets[event.key]);
    showMonth(target.slice(0, 7), target);
  });
  menu.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "open") return;
    comments.open = true;
    showMonth(selected.slice(0, 7));
  });
  menu.addEventListener("toggle", (event) => {
    if (event.newState === "open" && document.activeElement?.matches("#day-menu-toggle:focus-visible")) {
      grid.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
    }
  });

  return {
    update(date, datesWithComments) {
      if (date !== selected) month = date.slice(0, 7);
      selected = date;
      markedDates = datesWithComments;
      if (menu.matches(":popover-open")) draw();
    },
    showSelectedMonth() {
      if (month !== selected.slice(0, 7)) showMonth(selected.slice(0, 7));
    }
  };
}
