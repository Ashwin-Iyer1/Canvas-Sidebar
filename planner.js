// Canvas adapter based on BetterCampus 10.0.0's planner and range cache.
const canvasPlanner = (() => {
  const DAY = 86400000;
  const tasks = new Map();
  let coverage,
    queue = Promise.resolve();

  function addDays(date, count) {
    const result = new Date(date);
    result.setDate(result.getDate() + count);
    return result;
  }

  function dayNumber(date) {
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
  }

  async function request(path, method = "GET", payload) {
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
      throw new Error("Unexpected Canvas API URL");
    const headers = { Accept: "application/json" };
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      const csrf = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/);
      if (csrf) headers["X-CSRF-Token"] = decodeURIComponent(csrf[1]);
    }
    const response = await fetch(url, {
      method,
      headers,
      body: payload && JSON.stringify(payload),
      credentials: "same-origin",
      redirect: "error",
    });
    if (!response.ok) throw new Error("Canvas returned " + response.status);
    return response;
  }

  async function pages(path) {
    const seen = new Set(),
      rows = [];
    while (path) {
      const url = new URL(path, location.origin).href;
      if (seen.has(url)) throw new Error("Canvas repeated a results page");
      seen.add(url);
      const response = await request(url);
      const page = await response.json();
      if (!Array.isArray(page)) throw new Error("Unexpected Canvas results");
      rows.push(...page);
      path = response.headers
        .get("link")
        ?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return rows;
  }

  function normalize(row) {
    const p = row.plannable,
      type = row.plannable_type;
    if (p?.id == null) return;
    const marked = row.planner_override?.marked_complete;
    const submissions = row.submissions || {};
    const note =
      type === "planner_note" &&
      String(p.details || "")
        .toLowerCase()
        .startsWith("created using tasks for canvas");
    const announcement = type === "announcement";
    if (
      !announcement &&
      !note &&
      !["assignment", "quiz", "discussion", "discussion_topic"].includes(type)
    )
      return;
    return {
      key: type + "/" + p.id,
      id: p.id,
      course: String((note && p.course_id) || row.course_id || ""),
      type,
      title: p.title,
      url: (announcement && p.html_url) || row.html_url,
      due: announcement
        ? p.created_at
        : row.plannable_date || (note ? p.todo_date : p.due_at) || null,
      points: p.points_possible ?? null,
      score: null,
      override: row.planner_override?.id,
      done:
        typeof marked === "boolean"
          ? marked
          : Boolean(submissions.graded || submissions.submitted),
      graded: !announcement && marked !== false && Boolean(submissions.graded),
    };
  }

  async function submissionNodes(items, fields) {
    const result = new Map();
    const ids = [
      ...new Set(
        items.map((i) => String(i.id)).filter((id) => /^\d+$/.test(id)),
      ),
    ];
    if (!ids.length) return result;
    const query =
      "query MyQuery {" +
      ids
        .map(
          (id, i) =>
            "item" +
            i +
            ": assignment(id: " +
            id +
            ") { submissionsConnection { nodes { " +
            fields +
            " } } }",
        )
        .join("\n") +
      "}";
    const { data } = await (
      await request("/api/graphql", "POST", { query })
    ).json();
    ids.forEach((id, i) => {
      const nodes = data?.["item" + i]?.submissionsConnection?.nodes;
      if (Array.isArray(nodes)) result.set(id, nodes);
    });
    return result;
  }

  async function educators(end) {
    const rows = (await pages("/api/v1/users/self/todo")).filter(
      (r) => r.assignment && r.needs_grading_count > 0,
    );
    const nodes = await submissionNodes(
      rows.map((r) => r.assignment),
      "gradingStatus",
    ).catch(() => new Map());
    return rows.flatMap((row) => {
      const a = row.assignment,
        subs = nodes.get(String(a.id));
      const left = subs
        ? subs.filter((s) => s.gradingStatus === "needs_grading").length
        : (a.needs_grading_count ?? row.needs_grading_count);
      if (!left || (a.due_at && new Date(a.due_at) > end)) return [];
      return [
        {
          key: "grading/" + a.id,
          id: a.id,
          course: String(a.course_id),
          title: a.name,
          type: "grading",
          due: a.due_at,
          url: a.html_url,
          points: a.points_possible,
          left,
          total: subs?.length ?? left,
          done: false,
        },
      ];
    });
  }

  function nextSlice(start, end) {
    const span = (days) => Math.max(7, Math.min(28, days));
    if (!coverage) {
      const days = dayNumber(end) - dayNumber(start);
      const first = days > 28 ? addDays(end, -28) : start,
        last = addDays(end, span(days));
      return {
        from: addDays(first, -1),
        to: last,
        first,
        last,
        educator: true,
      };
    }
    if (start < coverage.first) {
      const first = new Date(
        +coverage.first - span(Math.ceil((coverage.first - start) / DAY)) * DAY,
      );
      return {
        from: first,
        to: coverage.first,
        first,
        last: coverage.last,
        educator: false,
      };
    }
    const last = new Date(
      +coverage.last + span(Math.ceil((end - coverage.last) / DAY)) * DAY,
    );
    return {
      from: coverage.last,
      to: last,
      first: coverage.first,
      last,
      educator: true,
    };
  }

  async function load(start, end) {
    while (!coverage || start < coverage.first || end > coverage.last) {
      const s = nextSlice(start, end);
      const query = new URLSearchParams({
        start_date: s.from.toISOString(),
        end_date: s.to.toISOString(),
        per_page: "100",
      });
      const [rows, grading] = await Promise.all([
        pages("/api/v1/planner/items?" + query),
        s.educator ? educators(s.to).catch(() => null) : null,
      ]);
      const items = rows.map(normalize).filter(Boolean);
      const completed = items.filter(
        (t) => t.done && t.type !== "announcement",
      );
      const nodes = await submissionNodes(
        completed,
        "gradingStatus grade score",
      ).catch(() => new Map());
      for (const task of items) {
        const grade = task.done && nodes.get(String(task.id))?.[0];
        if (grade) {
          task.graded = ["graded", "excused"].includes(grade.gradingStatus);
          task.score = task.graded ? grade.score : null;
        }
        if (!tasks.has(task.key)) tasks.set(task.key, task);
      }
      if (grading) {
        for (const [key, t] of tasks)
          if (t.type === "grading" && (!t.due || new Date(t.due) <= s.to))
            tasks.delete(key);
        for (const t of grading) tasks.set(t.key, t);
      }
      coverage = { first: s.first, last: s.last };
    }
  }

  async function setDone(task, done) {
    const existing = task.override != null;
    const payload = existing
      ? { marked_complete: done }
      : {
          plannable_type:
            task.type === "discussion" ? "discussion_topic" : task.type,
          plannable_id: task.id,
          marked_complete: done,
        };
    const response = await request(
      "/api/v1/planner/overrides" +
        (existing ? "/" + encodeURIComponent(task.override) : ""),
      existing ? "PUT" : "POST",
      payload,
    );
    const id = existing ? task.override : (await response.json()).id;
    Object.assign(tasks.get(task.key), {
      done,
      override: id,
      graded: done && task.graded,
    });
  }

  return {
    addDays,
    dayNumber,
    pages,
    request,
    tasks,
    setDone,
    ensure(start, end) {
      const pending = queue.then(() => load(start, end));
      queue = pending.catch(() => {});
      return pending;
    },
  };
})();
