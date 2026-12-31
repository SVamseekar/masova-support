// Each specialist has its own silhouette, short brief and result vocabulary.
const firstRun = {
  inventory_reorder: [
    "Check inventory",
    "Ingredients and reorder points",
    "Items checked and purchase orders",
  ],
  demand_forecast: [
    "Forecast demand",
    "Order history",
    "Forecast slots and store count",
  ],
  kitchen_coach: [
    "Check the kitchen",
    "Kitchen activity",
    "Service update count",
  ],
  shift_optimisation: [
    "Draft roster",
    "Team availability and demand",
    "Week start and draft shifts",
  ],
  churn_prevention: [
    "Find at-risk guests",
    "Guest activity",
    "Audience size and campaign count",
  ],
  review_response: [
    "Draft a reply",
    "Guest review and order history",
    "Review ID and reply length",
  ],
  dynamic_pricing: [
    "Evaluate prices",
    "Store orders and pricing signals",
    "Stores evaluated and suggestions",
  ],
};
const shortBrief = {
  inventory_reorder: "Plan ingredient purchases",
  demand_forecast: "Estimate demand by time slot",
  kitchen_coach: "Flag bottlenecks in service",
  shift_optimisation: "Plan next week’s roster",
  churn_prevention: "Identify guests at risk",
  review_response: "Draft a reply to a review",
  dynamic_pricing: "Evaluate price changes",
};
const profiles = {
  inventory_reorder: {
    brief:
      "Check stock and draft purchase orders for ingredients below their reorder point.",
    shape: [35, 20, 0, 0, 24, 0],
    metrics: (o) => [
      ["Items checked", o.items_checked],
      ["Orders drafted", o.pos_drafted],
    ],
    ask: "Which ingredients are below their reorder point?",
    action: "Check stock levels",
  },
  demand_forecast: {
    brief:
      "Forecast demand by time slot to plan prep and staffing at Oberkampf.",
    shape: [39, 13, 105, 0, 0, -52],
    metrics: (o) => [
      ["Forecast slots", o.forecasts],
      ["Stores", o.stores],
    ],
    ask: "How many orders has Oberkampf handled today?",
    action: "Ask about today’s volume",
  },
  kitchen_coach: {
    brief:
      "Check the kitchen queue for bottlenecks and prepare a service update.",
    shape: [25, 35, 0, 27, 0, 28],
    metrics: (o) => [
      ["Kitchen updates", o.notifications_sent],
      ["Stores checked", o.stores_processed],
    ],
  },
  shift_optimisation: {
    brief:
      "Build next week’s roster from forecast demand and the available team.",
    shape: [17, 34, 0, 34, -10, -28],
    metrics: (o, day) => [
      ["Shifts drafted", o.shifts_drafted],
      ["Week of", o.week_start && day(o.week_start)],
    ],
  },
  churn_prevention: {
    brief:
      "Identify guests at risk of leaving and prepare a win-back campaign.",
    shape: [37, 19, 180, 0, 0, 0],
    metrics: (o) => [
      ["Guests identified", o.customers_targeted],
      ["Campaigns", o.campaigns_created],
    ],
  },
  review_response: {
    brief: "Prepare a reply to a guest review for a manager to check.",
    shape: [32, 23, 62, 15, -15, -60],
    metrics: (o) => [
      ["Review", o.reviewId],
      [
        "Reply length",
        o.responseLength == null ? "—" : o.responseLength + " chars",
      ],
    ],
  },
  dynamic_pricing: {
    brief: "Evaluate pricing signals and flag potential changes for a manager.",
    shape: [38, 11, 35, 0, 36, -32],
    metrics: (o) => [
      ["Stores evaluated", o.stores_evaluated],
      ["Suggestions", o.suggestions_sent],
    ],
    action: "Compare store performance",
    ask: "Compare Oberkampf’s sales with other stores.",
  },
};
function emblem(key, large = false) {
  const [rx, ry, sweep, dx, dy, angle] = profiles[key].shape;
  const n = large ? 21 : 12;
  const rings = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1) - 0.5;
    return (
      '<ellipse rx="' +
      rx +
      '" ry="' +
      ry +
      '" transform="translate(' +
      (50 + t * dx) +
      " " +
      (50 + t * dy) +
      ") rotate(" +
      (angle + (t + 0.5) * sweep) +
      ')"/>'
    );
  });
  return (
    '<svg class="emblem" viewBox="0 0 100 100" aria-hidden="true">' +
    rings.join("") +
    "</svg>"
  );
}
const stamp = (t) =>
  new Date(t).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
function latestStep(state, key) {
  return state.turns.flatMap((t) => t.steps).findLast((s) => s.agent === key);
}
function failure(state, key) {
  const status = latestStep(state, key)?.status;
  return status === "timeout"
    ? "Timed out"
    : status === "error"
    ? "Run failed"
    : "";
}
export function directory(state, job, { agents, esc, icon, button, btn }) {
  const keys = Object.keys(agents);
  const pending = state.queue.length;
  const list = keys
    .map((key) => {
      const [title, , summary] = agents[key],
        run = state.runs[key];
      const active = job?.active === key;
      const done = job?.done[key];
      const note = active
        ? "Running…"
        : done
        ? { timeout: "Timed out", error: "Run failed", skipped: "Skipped" }[
            done
          ] || "Finished"
        : failure(state, key) || (run ? summary(run.output) : shortBrief[key]);
      const drafts = state.queue.filter((p) => p.agent === key);
      return button(
        "detail",
        emblem(key) +
          "<span>" +
          title +
          "<small>" +
          esc(note) +
          "</small></span>" +
          (drafts.length
            ? '<i class="waiting" title="Pending decision" aria-label="Pending decision"></i>'
            : "") +
          icon("ChevronRight"),
        key,
        "agentRow" + (active ? " working" : "")
      );
    })
    .join("");
  return `<div class="scrollPane directory">
 <div class="sectionIntro"><h2>Specialists</h2><small>Oberkampf · Paris 11ᵉ</small></div>
 ${list}</div><div class="railFoot">
 ${
   job
     ? '<small role="status">' + esc(job.label) + "</small>"
     : pending
     ? btn(
         "queue",
         '<i class="waiting"></i>' +
           pending +
           " pending decision" +
           (pending === 1 ? "" : "s") +
           icon("ArrowRight"),
         "",
         'class="decisionLink"'
       )
     : ""
 }
 ${btn("execute:all", "Run all seven", "Layers", 'class="primaryRail"')}</div>`;
}
function context(key, run, state, live, proposals, h) {
  const { icon, esc, day, button, chart, euro } = h;
  const o = run?.output;
  const rows = proposals
    .filter((p) => p.payload.run_id === run?.run_id)
    .flatMap((p) => p.payload.items || []);
  const heading = (s) => "<h4>" + s + "</h4>";
  const line = (a, b) =>
    '<div class="datum"><span>' + esc(a) + "</span><b>" + esc(b) + "</b></div>";
  if (key === "shift_optimisation" && rows.length) {
    const dates = [...new Set(rows.map((r) => r.date))].sort();
    return (
      heading("Draft schedule") +
      dates
        .map((d) => {
          const shifts = rows.filter((r) => r.date === d);
          return (
            "<details><summary>" +
            day(d) +
            "<small>" +
            shifts.length +
            " shifts</small>" +
            icon("ChevronDown") +
            "</summary>" +
            shifts
              .map((s) =>
                line(s.staffName || s.itemName, s.startTime + " – " + s.endTime)
              )
              .join("") +
            "</details>"
          );
        })
        .join("")
    );
  }
  if (key === "inventory_reorder" && rows.length) {
    return (
      heading("Proposed purchases") +
      rows
        .map((i) => line(i.itemName, i.quantity + " × " + euro(i.unitCost)))
        .join("")
    );
  }
  if (key === "kitchen_coach") {
    return (
      heading("Kitchen now") +
      ["RECEIVED", "PREPARING", "READY"]
        .map((status, i) =>
          line(
            ["Waiting", "Preparing", "Ready"][i],
            live.tickets.filter((t) => t.status === status).length
          )
        )
        .join("") +
      button("tab", "Open kitchen" + icon("ArrowRight"), "kitchen", "textLink")
    );
  }
  if (
    ["demand_forecast", "dynamic_pricing", "shift_optimisation"].includes(
      key
    ) &&
    state.chart.length
  ) {
    const sales = key === "dynamic_pricing";
    return (
      heading(sales ? "Recorded sales" : "Completed orders") +
      chart(
        state.chart.map((r) => (sales ? r.sales : r.orders)),
        state.chart.map((r) => day(r.day)),
        sales ? euro : (v) => v + " orders"
      )
    );
  }
  if (!o) return "";
  if (key === "inventory_reorder" && !o.items_checked)
    return "<p>No items were checked. Use the stock lookup to see current shortages.</p>";
  return "";
}
function execution(run, { icon, esc }) {
  if (!run?.calls?.length) return "";
  const calls = run.calls.map(
    (c) =>
      '<div class="datum"><span>' +
      esc(c.method + " " + c.path) +
      "</span><small>" +
      esc(c.ms) +
      " ms</small></div>"
  );
  return (
    '<details class="sources"><summary>Local requests<small>' +
    calls.length +
    "</small>" +
    icon("ChevronDown") +
    "</summary>" +
    calls.join("") +
    "</details>"
  );
}
function blockedReason(p) {
  const payload = p.payload || {};
  if (
    payload.source !== "rule_fallback" &&
    (payload.items?.length ||
      payload.message ||
      payload.draftResponse ||
      payload.brief ||
      payload.topHours?.length ||
      payload.forecasts?.length)
  ) {
    if (p.agent === "churn_prevention" && payload.audienceCount)
      return `${payload.audienceCount} guests · ${payload.discountPercent || 15}% off · Review draft`;
    if (p.agent === "review_response" && payload.rating)
      return `${payload.rating}★ reply ready · Review draft`;
    if (p.agent === "demand_forecast" && payload.peakHour)
      return `Peak at ${payload.peakHour} · Review draft`;
    if (p.agent === "kitchen_coach" && payload.metrics)
      return `${payload.metrics.ticket_count} orders analyzed · Review draft`;
    return "Ready for approval · Review draft";
  }
  return (
    ({
      review_response: "Reply text unavailable",
      demand_forecast: "Forecast breakdown unavailable",
      kitchen_coach: "Kitchen brief unavailable",
      churn_prevention: "Audience details unavailable",
    }[p.agent] || "Missing draft details") + " · Approval blocked"
  );
}
export function inspector(key, state, live, job, h) {
  const { agents, esc, icon, btn, button, draftTitle, day } = h;
  const [name, , summary] = agents[key];
  const profile = profiles[key],
    run = state.runs[key];
  const drafts = state.queue.filter((p) => p.agent === key);
  const history = state.history
    .filter((r) => r.agent === key && r.run_id !== run?.run_id)
    .slice(0, 4);
  const decisions = state.decisions.filter((d) => d.agent === key).slice(0, 3);
  const fail = failure(state, key);
  const keys = Object.keys(agents);
  const index = keys.indexOf(key);
  function move(delta) {
    const to = keys[(index + keys.length + delta) % keys.length];
    const title = (delta < 0 ? "Previous" : "Next") + " · " + agents[to][0];
    return (
      '<button type="button" class="' +
      (delta < 0 ? "previous" : "next") +
      '" data-service="detail" data-value="' +
      to +
      '" aria-label="' +
      title +
      '" title="' +
      title +
      '">' +
      icon("ChevronRight") +
      "</button>"
    );
  }
  const [action, inputs, outputs] = firstRun[key];
  const result = run
    ? `<div class="resultTitle"><h4>${
        fail ? "Previous result" : "Latest result"
      }</h4><small>${stamp(run.timestamp)} Paris</small></div>
 <div class="metrics">${profile
   .metrics(run.output, day)
   .map(
     ([label, v]) =>
       "<div><strong>" +
       esc(v ?? "—") +
       "</strong><small>" +
       label +
       "</small></div>"
   )
   .join("")}</div>
 ${btn(
   "run:" + run.run_id,
   "Inspect run <small>" +
     Math.round(run.latency_ms) +
     " ms</small>" +
     icon("ChevronRight"),
   "Activity",
   'class="traceLink"'
 )}`
    : `<div class="preview"><h4>Before the first run</h4>
    <div>${icon("BookOpen")}<span><small>Uses</small>${inputs}</span></div>
    <div>${icon(
      "ClipboardList"
    )}<span><small>Returns</small>${outputs}</span></div></div>`;
  return `<div class="profileNav">
 ${button(
   "agents",
   icon("ArrowLeft") + "All specialists",
   "",
   "textLink backAgents"
 )}<small>${index + 1} / ${keys.length}</small>${move(-1)}${move(
    1
  )}</div><div class="scrollPane inspector">
 <div class="profile"><div><small>Oberkampf</small><h2>${name}</h2></div>${emblem(
    key,
    true
  )}</div>
 <p>${profile.brief}</p>
 ${
   fail ? '<p role="status">' + fail + ". Run again to retry.</p>" : ""
 }${result}
 ${drafts
   .map((p) =>
     btn(
       "draft:" + p.proposal_id,
       '<i class="waiting"></i><span>' +
         esc(draftTitle(p)) +
         "<small>" +
         blockedReason(p) +
         "</small></span>" +
         icon("ChevronRight"),
       "",
       'class="pendingDraft"'
     )
   )
   .join("")}
 <div id="insight">${context(key, run, state, live, drafts, h)}</div>
 ${
   profile.ask
     ? btn(
         "ask:" + profile.ask,
         profile.action + icon("ArrowUpRight"),
         "",
         'class="textLink"'
       )
     : ""
 }
 ${execution(run, h)}
 ${
   decisions.length
     ? "<h4>Decisions</h4>" +
       decisions
         .map(
           (d) =>
             '<div class="datum">' +
             (d.action === "approve" ? "Approved" : "Declined") +
             "<small>" +
             stamp(d.timestamp * 1000) +
             "</small></div>"
         )
         .join("")
     : ""
 }
 ${
   history.length
     ? "<h4>Earlier runs</h4>" +
       history
         .map((r) =>
           btn(
             "run:" + r.run_id,
             esc(summary(r.output)) +
               "<small>" +
               stamp(r.timestamp) +
               "</small>" +
               icon("ChevronRight"),
             "",
             'class="traceLink"'
           )
         )
         .join("")
     : ""
 }
 </div><div class="railFoot">${btn(
   "execute:" + key,
   job?.active === key ? "Running…" : run ? "Run again" : action,
   run ? "RotateCw" : "Play",
   'class="primaryRail"'
 )}</div>`;
}
