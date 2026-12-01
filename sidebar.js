(() => {
  const coursePage = location.pathname.match(/^\/courses\/(\d+)\/?$/)?.[1];
  if (
    !coursePage &&
    !["/", "/dashboard", "/dashboard/"].includes(location.pathname)
  )
    return;
  const api = canvasPlanner;
  const SVG = "http://www.w3.org/2000/svg";
  const paths = {
    Announcements: "m3 11 18-5v12L3 14z M6 15a3 3 0 0 0 5.8 1.6",
    Assigned:
      "M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M2 6h4 M2 10h4 M2 14h4 M2 18h4 M13 8l6-6 3 3-6 6-4 1z",
    Done: "m20 6-11 11-5-5",
    chevron: "m6 9 6 6 6-6",
    previous: "m12 19-7-7 7-7 M19 12H5",
    next: "M5 12h14 m-7-7 7 7-7 7",
    settings:
      "m10 2-.6 2.6-2 .9L5 4.7 2.8 8.3l2 1.8v3.7l-2 1.9L5 19.3l2.4-.8 2 .9L10 22h4l.6-2.6 2-.9 2.4.8 2.2-3.6-2-1.9v-3.7l2-1.8L19 4.7l-2.4.8-2-.9L14 2z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    pending: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
    edit: "m4 16-1 5 5-1L21 7l-4-4z",
    sync: "M20 7v5h-5 M4 17v-5h5 M5 8a8 8 0 0 1 13-3l2 3 M4 16l2 3a8 8 0 0 0 13-3",
  };
  function el(tag, cls, txt) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt != null) node.textContent = txt;
    return node;
  }
  function svg(tag, attrs) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val);
    return node;
  }
  function icon(name, size = 18) {
    const node = svg("svg", {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": true,
    });
    node.append(svg("path", { d: paths[name] }));
    return node;
  }
  function button(label, cls, action, child) {
    const b = el("button", cls);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(child ?? label);
    b.onclick = action;
    return b;
  }
  function link(label, url) {
    const a = el("a", "task-title", label);
    try {
      const dest = new URL(url, location.origin);
      if (url && ["https:", "http:"].includes(dest.protocol)) {
        a.href = dest.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
    } catch {}
    return a;
  }
  const state = { period: "Week", days: 7, overdue: true, rings: true };
  const courseData = new Map(),
    edits = new Map(),
    read = new Set(),
    collapsed = new Set(),
    busy = new Set();
  let prefix,
    tab = "Assigned",
    anchor = new Date(),
    selected = "",
    panel = null,
    error = "",
    loading = true,
    ready = false,
    version = 0,
    initialized = false;
  const host = el("bettercampus-todo-list");
  host.dataset.standalone = "";
  const shadow = host.attachShadow({ mode: "open" }),
    root = el("section");
  root.id = "bettercanvas-todo-list";
  const logo = el("img", "sidebar-logo");
  logo.src = chrome.runtime.getURL("icons/icon-48.png");
  logo.alt = "";
  logo.width = logo.height = 24;
  shadow.append(el("style", null, sidebarStyles), root);
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const range = () => {
    const start = midnight(anchor),
      days =
        { Day: 1, Week: 7, Month: 30, Custom: state.days }[state.period] || 7;
    return { start, end: api.addDays(start, days), days };
  };
  const short = (d) =>
    d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const colors = [
    "#91349b",
    "#0076b8",
    "#d41e00",
    "#008568",
    "#956220",
    "#5854a8",
  ];
  const color = (id) =>
    courseData.get(id)?.color ||
    colors[
      Array.from(String(id)).reduce((n, c) => n + c.charCodeAt(0), 0) %
        colors.length
    ];
  const courseName = (id) =>
    courseData.get(id)?.name || (id ? "Course " + id : "Personal");
  const save = (key, val) => chrome.storage.local.set({ [prefix + key]: val });
  function options(list, value) {
    const s = el("select");
    for (const [v, label] of list) {
      const o = el("option", null, label);
      o.value = v;
      s.append(o);
    }
    s.value = value;
    return s;
  }
  function label(text, input) {
    const l = el("label", null, text);
    l.append(input);
    return l;
  }
  function openPanel(p) {
    panel = p;
    render();
    root.querySelector(".panel input, .panel button")?.focus();
  }
  function storeValue(key, value) {
    if (key === "settings") Object.assign(state, value);
    if (key.startsWith("task:")) {
      const id = key.slice(5);
      if (value) edits.set(id, value);
      else edits.delete(id);
    }
    if (key.startsWith("read:")) {
      const id = key.slice(5);
      if (value) read.add(id);
      else read.delete(id);
    }
  }
  async function loadRange() {
    const ticket = ++version,
      { start, end } = range();
    loading = true;
    error = "";
    render();
    try {
      await api.ensure(api.addDays(start, -7), end);
      if (ticket === version) ready = true;
    } catch {
      if (ticket === version) {
        ready = false;
        error =
          "Couldn’t load the Canvas planner. Check your Canvas session and try again.";
      }
    } finally {
      if (ticket === version) {
        loading = false;
        host.toggleAttribute("data-ready", ready);
        render();
      }
    }
  }
  function items() {
    const { start, end } = range(),
      now = new Date(),
      current = now >= start && now < end;
    const list = [...api.tasks.values()].map((t) => ({
      ...t,
      ...edits.get(t.key),
    }));
    for (const [key, t] of edits)
      if (key.startsWith("local/")) list.push({ ...t, key, type: "personal" });
    return list
      .filter((t) => {
        if (
          (coursePage && t.course !== coursePage) ||
          courseData.get(t.course)?.past
        )
          return false;
        if (!t.due) return true;
        const d = new Date(t.due);
        if (t.type === "announcement")
          return d >= api.addDays(start, -7) && d <= end;
        if (t.type === "grading") return d <= end;
        return (
          (d >= start && d < end) ||
          (current &&
            state.overdue &&
            !t.done &&
            d < now &&
            (now - d) / 86400000 < 7)
        );
      })
      .sort((a, b) => new Date(a.due || 0) - new Date(b.due || 0));
  }

  function chart(list) {
    const groups = new Map();
    for (const t of list.filter((t) => t.type !== "announcement")) {
      const g = groups.get(t.course) || { done: 0, total: 0 };
      g.done += t.type === "grading" ? t.total - t.left : Number(!!t.done);
      g.total += t.type === "grading" ? t.total : 1;
      groups.set(t.course, g);
    }
    const box = el("div", "rings"),
      gauge = svg("svg", {
        viewBox: "0 0 300 300",
        "aria-label": "Course progress",
      });
    const center = el("div", "center"),
      pct = el("strong"),
      fraction = el("small");
    center.append(pct, fraction);
    const total = [...groups.values()].reduce(
      (a, b) => ({ done: a.done + b.done, total: a.total + b.total }),
      { done: 0, total: 0 },
    );
    const show = (g) => {
      pct.textContent =
        (g.total ? Math.round((100 * g.done) / g.total) : 0) + "%";
      fraction.textContent = g.done + "/" + g.total;
    };
    show(groups.get(selected) || total);
    const spacing = 85 / Math.max(1, groups.size),
      width = Math.max(2, spacing - Math.min(7, spacing / 4));
    let index = 0;
    for (const [id, g] of groups) {
      const r = 150 - (index++ + 0.5) * spacing,
        c = 2 * Math.PI * r;
      const name = courseName(id) + " • " + g.done + "/" + g.total;
      const ring = svg("g", {
        role: "button",
        tabindex: 0,
        "aria-label": name,
        opacity: selected && selected !== id ? 0.35 : 1,
      });
      ring.append(svg("title", {}));
      ring.firstChild.textContent = name;
      const circle = {
        cx: 150,
        cy: 150,
        r,
        fill: "none",
        stroke: color(id),
        "stroke-width": width,
      };
      ring.append(svg("circle", { ...circle, opacity: 0.33 }));
      if (g.done)
        ring.append(
          svg("circle", {
            ...circle,
            "stroke-dasharray": c,
            "stroke-dashoffset": c * (1 - g.done / g.total),
            "stroke-linecap": "round",
            transform: "rotate(-90 150 150)",
          }),
        );
      ring.onmouseenter = ring.onfocus = () => show(g);
      ring.onmouseleave = ring.onblur = () =>
        show(groups.get(selected) || total);
      ring.onclick = () => {
        selected = selected === id ? "" : id;
        render();
      };
      ring.onkeydown = (e) => {
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          ring.onclick();
        }
      };
      gauge.append(ring);
    }
    if (!groups.size)
      gauge.append(
        svg("circle", {
          cx: 150,
          cy: 150,
          r: 132,
          fill: "none",
          stroke: "var(--muted)",
          "stroke-width": 19,
        }),
      );
    box.append(gauge, center);
    return box;
  }
  function groupName(t) {
    if (t.type === "announcement") return read.has(t.key) ? "Read" : "Unread";
    if (t.type === "grading") return "To grade";
    if (t.done) return t.graded ? "Graded" : "Completed";
    if (!t.due) return "No due date";
    const d = new Date(t.due),
      now = new Date(),
      diff = api.dayNumber(d) - api.dayNumber(now);
    if (d < now) return "Overdue";
    if (diff === 0) return d - now < 7 * 3600000 ? "Due soon" : "Due today";
    return diff === 1
      ? "Due tomorrow"
      : diff < 5
        ? "Due in " + diff + " days"
        : "Due later";
  }
  async function toggle(t) {
    if (busy.has(t.key)) return;
    busy.add(t.key);
    render();
    try {
      if (t.type === "announcement")
        await save("read:" + t.key, !read.has(t.key));
      else if (t.type === "personal")
        await save("task:" + t.key, { ...edits.get(t.key), done: !t.done });
      else await api.setDone(t, !t.done);
    } catch {
      error =
        "Couldn’t save that change. Check your Canvas session and try again.";
    } finally {
      busy.delete(t.key);
      render();
    }
  }
  function card(t) {
    const a = el("article", "card");
    a.style.setProperty("--course", color(t.course));
    const top = el("div", "title-line"),
      name = el("span", "course", courseName(t.course));
    top.append(name);
    name.title = name.textContent;
    const announcement = t.type === "announcement",
      checked = announcement ? read.has(t.key) : t.done;
    if (t.type !== "grading") {
      const action = button(
        announcement
          ? checked
            ? "Mark unread"
            : "Mark read"
          : checked
            ? "Mark incomplete"
            : "Mark complete",
        "status",
        () => toggle(t),
        icon(checked ? "Done" : "pending", 16),
      );
      action.disabled = busy.has(t.key);
      top.append(action);
    }
    const line = el("div", "title-line");
    const title = link(t.title, t.url);
    title.title = t.title;
    line.append(title);
    if (announcement)
      title.addEventListener("click", () => {
        if (!read.has(t.key)) void toggle(t);
      });
    if (!announcement && t.type !== "grading")
      line.append(
        button(
          "Edit task",
          "edit",
          () => openPanel({ kind: "edit", task: t }),
          icon("edit", 14),
        ),
      );
    const meta = el("div", "meta"),
      date = new Date(t.due);
    const dateText = t.due
      ? date.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit" }) +
        " at " +
        date
          .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
          .replace(/\s/g, "")
          .toLowerCase()
      : "No due date";
    meta.append(
      el(
        "span",
        null,
        (t.due ? (announcement ? "Posted " : "Due ") : "") + dateText,
      ),
      el(
        "span",
        null,
        t.type === "grading"
          ? t.left + " to grade"
          : t.points != null
            ? (t.score != null ? t.score + "/" : "") + t.points + "pts"
            : "",
      ),
    );
    a.append(top, line, meta);
    return a;
  }
  function editor() {
    const p = el("form", "panel"),
      kind = panel.kind,
      actions = el("div", "actions");
    actions.append(button("Close", "", () => openPanel(null)));
    if (kind === "sync") {
      p.append(
        el("h3", null, "Calendar sync"),
        el(
          "p",
          null,
          "Open Calendar Feed in Canvas Calendar, then subscribe to its URL in Google Calendar or Outlook.",
        ),
        link("Open Canvas Calendar", "/calendar"),
      );
    } else if (kind === "settings") {
      p.append(el("h3", null, "To-do settings"));
      for (const [key, name] of [
        ["overdue", "Show overdue work"],
        ["rings", "Show course progress"],
      ]) {
        const input = el("input");
        input.type = "checkbox";
        input.checked = state[key];
        input.onchange = () =>
          save("settings", { ...state, [key]: input.checked });
        const l = el("label");
        l.append(input, " " + name);
        p.append(l);
      }
      const days = el("input");
      days.type = "number";
      days.min = 1;
      days.max = 365;
      days.value = state.days;
      p.append(label("Custom period (days)", days));
      p.onsubmit = async (e) => {
        e.preventDefault();
        await save("settings", { ...state, days: days.valueAsNumber });
        openPanel(null);
      };
      const b = el("button", null, "Save");
      actions.append(b);
    } else {
      const t = panel.task,
        key = t?.key || "local/" + crypto.randomUUID(),
        name = el("input"),
        date = el("input");
      name.required = true;
      name.maxLength = 500;
      name.value = t?.title || "";
      date.type = "datetime-local";
      const d = t?.due ? new Date(t.due) : new Date(range().start);
      if (!t) d.setHours(23, 59);
      date.value = new Date(+d - d.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      const courses = options(
        [
          ["", "Personal"],
          ...[...courseData]
            .filter(([, c]) => !c.past)
            .map(([id, c]) => [id, c.name]),
        ],
        t?.course || coursePage || "",
      );
      p.append(
        el("h3", null, t ? "Edit task" : "Add task"),
        label("Title", name),
        label("Due", date),
        label("Course", courses),
      );
      p.onsubmit = async (e) => {
        e.preventDefault();
        if (!name.value.trim()) {
          name.focus();
          return;
        }
        const values = {
          ...edits.get(key),
          title: name.value.trim(),
          due: date.value ? new Date(date.value).toISOString() : null,
          course: courses.value,
        };
        await save("task:" + key, values);
        openPanel(null);
      };
      if (t?.type === "personal")
        actions.prepend(
          button("Delete task", "", async () => {
            await chrome.storage.local.remove(prefix + "task:" + key);
            openPanel(null);
          }),
        );
      const b = el("button", null, "Save");
      actions.append(b);
    }
    p.append(actions);
    return p;
  }
  function render() {
    root.replaceChildren();
    const header = el("header"),
      heading = el("h2", "sidebar-heading"),
      tools = el("div", "period");
    const sync = button(
      "Calendar sync",
      "sync",
      () => openPanel({ kind: "sync" }),
      icon("sync", 13),
    );
    sync.append("Sync");
    tools.append(
      sync,
      button(
        "To-do settings",
        "gear",
        () => openPanel({ kind: "settings" }),
        icon("settings", 16),
      ),
    );
    heading.append(logo, "To-Do List");
    header.append(heading, tools);
    root.append(header);
    if (!initialized) {
      root.append(el("p", "notice", error || "Loading Canvas…"));
      if (error) root.append(button("Retry", "raised", init));
      return;
    }
    if (panel) root.append(editor());
    const { start, end, days } = range(),
      row = el("div", "row"),
      period = el("div", "period");
    const sel = options(
      ["Day", "Week", "Month", "Custom"].map((v) => [v, v]),
      state.period,
    );
    sel.className = "range";
    sel.setAttribute("aria-label", "Time period");
    sel.onchange = async () => {
      anchor = new Date();
      await save("settings", { ...state, period: sel.value });
    };
    function move(n) {
      anchor = api.addDays(anchor, n * days);
      selected = "";
      void loadRange();
    }
    period.append(
      button("Previous period", "", () => move(-1), icon("previous")),
      el(
        "span",
        null,
        short(start) + (days === 1 ? "" : " - " + short(api.addDays(end, -1))),
      ),
      button("Next period", "", () => move(1), icon("next")),
    );
    row.append(sel, period);
    root.append(row);
    if (error) {
      root.append(
        el("p", "error", error),
        button("Retry", "raised", loadRange),
      );
    }
    if (loading || !ready) {
      if (loading) root.append(el("p", "notice", "Loading Canvas…"));
      return;
    }
    const list = items();
    if (state.rings) root.append(chart(list));
    if (selected)
      root.append(
        button(
          "Clear course filter",
          "filter",
          () => {
            selected = "";
            render();
          },
          courseName(selected) + " ×",
        ),
      );
    const tabs = el("nav", "tabs");
    tabs.setAttribute("aria-label", "To-do categories");
    const visible = list.filter((t) => !selected || selected === t.course);
    for (const name of ["Announcements", "Assigned", "Done"]) {
      const glyph = el("span", "tab-icon");
      glyph.append(icon(name, name === "Announcements" ? 20 : 18));
      const count =
        name === "Announcements" &&
        visible.filter((t) => t.type === "announcement" && !read.has(t.key))
          .length;
      if (count) glyph.append(el("span", "badge", count));
      const b = button(
        name,
        "",
        () => {
          tab = name;
          render();
        },
        glyph,
      );
      b.setAttribute("aria-pressed", String(tab === name));
      tabs.append(b);
    }
    root.append(tabs);
    const groups = new Map();
    for (const t of visible) {
      if (
        (t.type === "announcement"
          ? "Announcements"
          : t.done
            ? "Done"
            : "Assigned") !== tab
      )
        continue;
      const name = groupName(t);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(t);
    }
    for (const [name, tasks] of [...groups].sort(
      ([a], [b]) => (a === "Read") - (b === "Read"),
    )) {
      const key = tab + name,
        b = button(
          name,
          "group-title",
          () => {
            collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key);
            render();
          },
          el("span", null, name),
        );
      b.append(icon("chevron", 16));
      b.setAttribute("aria-expanded", String(!collapsed.has(key)));
      root.append(b);
      if (!collapsed.has(key)) root.append(...tasks.map(card));
    }
    if (!groups.size)
      root.append(
        el(
          "p",
          "notice",
          tab === "Done"
            ? "No completed tasks this period."
            : tab === "Assigned"
              ? "You’re all caught up."
              : "No announcements this period.",
        ),
      );
    root.append(
      button("+ Add Task", "raised", () => openPanel({ kind: "add" })),
    );
  }
  async function init() {
    error = "";
    render();
    try {
      const [me, courses, colors] = await Promise.all([
        api.request("/api/v1/users/self/profile").then((r) => r.json()),
        api.pages("/api/v1/courses?per_page=100").catch(() => []),
        api
          .request("/api/v1/users/self/colors")
          .then((r) => r.json())
          .catch(() => ({})),
      ]);
      if (me.id == null) throw Error();
      for (const c of courses) {
        const custom = colors.custom_colors?.["course_" + c.id];
        courseData.set(String(c.id), {
          name: c.course_code || c.name,
          color: /^#[0-9a-f]{6}$/i.test(custom) ? custom : null,
          past:
            c.workflow_state === "completed" ||
            Boolean(c.end_at && new Date(c.end_at) < new Date()),
        });
      }
      prefix = location.origin + "/" + me.id + "/";
      const data = await chrome.storage.local.get(null);
      for (const [key, value] of Object.entries(data))
        if (key.startsWith(prefix)) storeValue(key.slice(prefix.length), value);
      initialized = true;
      await loadRange();
    } catch {
      error = "Couldn’t load your Canvas account.";
      render();
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !prefix) return;
    const old = range();
    let changed = false;
    for (const [key, c] of Object.entries(changes))
      if (key.startsWith(prefix)) {
        storeValue(key.slice(prefix.length), c.newValue);
        changed = true;
      }
    if (changed) {
      if (+old.start !== +range().start || +old.end !== +range().end)
        void loadRange();
      else render();
    }
  });
  let started = false;
  function mount() {
    const wrap = document.querySelector("#right-side-wrapper");
    if (!wrap) return;
    if (wrap.querySelector("bettercampus-todo-list:not([data-standalone])")) {
      if (host.isConnected) host.remove();
      return;
    }
    if (host.parentNode !== wrap) wrap.prepend(host);
    if (!started) {
      started = true;
      void init();
    }
  }
  mount();
  new MutationObserver(mount).observe(document.body, {
    childList: true,
    subtree: true,
  });
})();
