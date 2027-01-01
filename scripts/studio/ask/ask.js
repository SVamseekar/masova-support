import "./weave.js";
import * as live from "./live.js?v=11";
const $ = (s) => document.querySelector(s),
  input = $("textarea"),
  modal = $("dialog");
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const inlineMd = (s) =>
  esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
function formatReply(raw) {
  const clean = String(raw ?? "")
    .replace(/[\u202f\u00a0]/g, " ")
    .replace(/([.!?])([A-Z])/g, "$1 $2")
    .trim();
  if (!clean) return "";
  const lines = clean.split(/\r?\n/);
  const out = [];
  let listType = "";
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = "";
    }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const ul = line.match(/^[-*•]\s+(.+)/);
    const ol = line.match(/^\d+[.)]\s+(.+)/);
    if (ul) {
      if (listType !== "ul") {
        closeList();
        out.push('<ul class="replyList">');
        listType = "ul";
      }
      out.push(`<li>${inlineMd(ul[1])}</li>`);
    } else if (ol) {
      if (listType !== "ol") {
        closeList();
        out.push('<ol class="replyList">');
        listType = "ol";
      }
      out.push(`<li>${inlineMd(ol[1])}</li>`);
    } else {
      closeList();
      out.push(`<p>${inlineMd(line)}</p>`);
    }
  }
  closeList();
  return out.join("");
}
function isProposalReady(p) {
  const payload = p?.payload || {};
  if (payload.source === "rule_fallback") return false;
  return Boolean(
    payload.items?.length ||
      payload.message ||
      payload.draftResponse ||
      payload.brief ||
      payload.topHours?.length ||
      payload.forecasts?.length
  );
}
const riskLabel = (p) =>
  ({
    DRAFT_PURCHASE_ORDER: "Medium risk",
    DRAFT_CHURN_CAMPAIGN: "Medium risk",
    SUGGEST_PRICE_ADJUSTMENT: "Medium risk",
    DRAFT_SHIFT_ROSTER: "Medium risk",
    DRAFT_KITCHEN_BRIEF: "Low risk",
    DRAFT_REVIEW_REPLY: "Low risk",
    WRITE_FORECAST: "Low risk",
  }[p?.type] || "Review required");
const icon = (n) =>
  `<svg aria-hidden="true"><use href="../icons.svg#${n}"/></svg>`;
const btn = (action, text, glyph = "", extra = "") =>
  `<button type="button" data-act="${esc(action)}" ${extra}>${
    glyph ? icon(glyph) : ""
  }${text}</button>`;
const euro = (n) =>
  n.toLocaleString("en-IE", { style: "currency", currency: "EUR" });
const day = (d) =>
  new Date(d + "T12:00").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });
const agents = {
  inventory_reorder: [
    "Inventory",
    "Package",
    (o) => o.items_checked + " items checked",
  ],
  demand_forecast: [
    "Demand forecast",
    "ChartSpline",
    (o) => o.forecasts + " forecast slots",
  ],
  kitchen_coach: [
    "Kitchen",
    "ChefHat",
    (o) =>
      o.notifications_sent +
      (o.notifications_sent === 1 ? " kitchen update" : " kitchen updates"),
  ],
  shift_optimisation: [
    "Staffing",
    "CalendarDays",
    (o) => o.shifts_drafted + " shifts drafted",
  ],
  churn_prevention: [
    "Guest retention",
    "HeartHandshake",
    (o) => o.customers_targeted + " guests identified",
  ],
  review_response: [
    "Review response",
    "MessageCircle",
    (o) => (o.draftGenerated ? "Reply drafted" : "No draft"),
  ],
  dynamic_pricing: [
    "Pricing",
    "Tags",
    (o) => (o.suggestions_sent ? "Price change suggested" : "Prices unchanged"),
  ],
};
const names = Object.keys(agents);
const messages = { fleet: "", customer: "" };
function runName(n) {
  return (
    agents[n]?.[0] ||
    { order_history: "Order history", list_decisions: "Decision queue" }[n] ||
    (n === "support_chat" ? "Guest support" : "Store assistant")
  );
}
let state,
  guest,
  turns = [],
  busy = false,
  noticeTimer,
  stack = [];

const noMotion = matchMedia("(prefers-reduced-motion: reduce)");
function animate(el, from, duration = 280) {
  if (el && !noMotion.matches)
    el.animate([from, { transform: "none", opacity: 1 }], {
      duration,
      easing: "cubic-bezier(.2,.8,.25,1)",
    });
}
function notice(msg) {
  clearTimeout(noticeTimer);
  $("#notice").textContent = msg;
  noticeTimer = setTimeout(() => ($("#notice").textContent = ""), 3400);
}
async function api(body) {
  const res = await fetch(
    guest ? "/harness/customer" : "/harness/fleet",
    body
      ? {
          signal: body.name === "turn" ? abort?.signal : undefined,
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Studio": "local" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" }
  );
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "This draft has changed. Reopen decisions to check its status."
        : "Couldn’t reach the demo store. Try again."
    );
  if (body?.name === "turn") {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "",
      done = false,
      total = 0,
      count = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      buffer += part.value;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (state.live) live.stream(event);
        if (event.event === "plan") {
          total = event.agents.length;
          if (total > 1)
            $(".pending").insertAdjacentHTML(
              "afterend",
              '<progress max="' +
                total +
                '" value="0" aria-label="Completed steps"></progress>'
            );
        }
        if (event.event === "finished" && total > 1) $("progress").value++;
        if (event.event === "started")
          $(".pending").textContent =
            (total > 1 ? ++count + " of " + total + " · " : "") +
            runName(event.agent) +
            "…";
        if (event.event === "result") done = true;
      }
    }
    if (!done)
      throw Error("The connection closed. Check activity before retrying.");
    return;
  }
  return res.json();
}
function clock() {
  const time = $("time");
  if (time && !state?.live)
    time.textContent =
      new Date().toLocaleTimeString("en-GB", {
        timeZone: "Europe/Paris",
        hour: "2-digit",
        minute: "2-digit",
      }) + " in Paris";
}
setInterval(clock, 15000);
function chrome() {
  const o = state.order || { orderNumber: "", customerName: "Guest" };
  const switcher = $(".modes");
  $("header").innerHTML = `<a class="brand" href="${
    guest ? "#guest" : "#store"
  }"><img src="symbol.svg" alt="">MaSoVa</a>
 <div class="divider"></div>
 ${btn(
   guest ? "order" : "store",
   guest ? "Order #" + esc(o.orderNumber.split("-").pop()) : "Oberkampf",
   "",
   'class="location"'
 ).replace("</button>", icon("ChevronDown") + "</button>")}
 <nav>${
   guest
     ? ""
     : btn(
         "queue",
         `<span>Decisions</span><b>${state.queue.length}</b>`,
         "ListChecks",
         'aria-label="Decisions"'
       ) +
       btn(
         "activity",
         "<span>Activity</span>",
         "History",
         'aria-label="Activity"'
       )
 }
 <div class="modes"><a href="#store" aria-current="${!guest}">Fleet operations</a><a href="#guest" aria-current="${guest}">Customer support</a></div></nav>`;
  if (switcher) {
    $(".modes").replaceWith(switcher);
    for (const a of switcher.children)
      a.setAttribute(
        "aria-current",
        String(a.hash === (guest ? "#guest" : "#store"))
      );
  }
  $("h1").textContent = guest
    ? "How can I help, " + o.customerName.split(" ")[0] + "?"
    : "What needs attention?";
  input.placeholder = guest
    ? "Ask about your order or the menu…"
    : "Ask about your store…";
  $("#tools").innerHTML = `${
    guest
      ? btn("order", "My order", "ShoppingBag")
      : btn("agents", "Specialists" + icon("ChevronDown"), "Layers")
  }
 ${turns.length ? btn("memory", "Conversation", "NotebookText") : ""}
 <button class="send" aria-label="Send message">${icon("ArrowUp")}</button>`;
  const ideas = guest
    ? [
        ["Track my order", "Bike"],
        ["Show pizzas", "Pizza"],
        ["Store hours", "Clock3"],
      ]
    : [
        ["Store briefing", "NotebookText"],
        ["Check stock", "Package"],
        ["Show sales", "ChartNoAxesCombined"],
      ];
  $("#ideas").innerHTML = ideas.map(([q, g]) => btn("ask:" + q, q, g)).join("");
  $("footer").innerHTML = `<span><i></i>Local demo</span><time></time>${btn(
    "shortcuts",
    "Shortcuts <kbd>⌘ K</kbd>"
  )}`;
  clock();
  if (state.live)
    live.mount(guest, state, {
      notify: notice,
      panel,
      btn,
      esc,
      euro,
      icon,
      agents,
      draftTitle,
      day,
    });
}
function resize() {
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}
input.oninput = () => {
  messages[guest ? "customer" : "fleet"] = input.value;
  resize();
};
async function page() {
  modal.close();
  guest = location.hash === "#guest";
  if (guest && location.search)
    history.replaceState(null, "", location.pathname + "#guest");
  const switcher = $(".modes");
  if (switcher) {
    for (const a of switcher.children)
      a.setAttribute(
        "aria-current",
        String(a.hash === (guest ? "#guest" : "#store"))
      );
  }
  const view = guest;
  $("body").classList.add("loading");
  let next;
  try {
    next = await api();
  } catch (e) {
    $("body").classList.remove("loading");
    const offline = $("#offline");
    if (offline) {
      offline.hidden = false;
      offline.innerHTML = `<span>${icon("CircleAlert")}Couldn’t reach the demo store.</span>${btn(
        "reconnect",
        "Retry",
        "RotateCw"
      )}`;
    }
    return;
  }
  if (view !== guest) return;
  if ($("#offline")) $("#offline").hidden = true;
  state = next;
  turns = state.turns;
  $("body").classList.remove("loading");
  input.value = messages[guest ? "customer" : "fleet"];
  resize();
  chrome();
  document.body.classList.toggle("active", !!turns.length);
  $("#thread").innerHTML = turns.map(exchange).join("");
  animate($("#stage"), { opacity: 0, transform: "translateY(6px)" }, 390);
  if (turns.length) revealLatest();
  else scrollTo(0, 0);
}
function plot(metric) {
  const rows = state.chart,
    values = rows.map((r) => r[metric]),
    max = Math.max(...values);
  const fmt = (v) => (metric === "sales" ? euro(v) : v.toLocaleString("en-GB"));
  return `<div class="plot">
 <div class="line"><strong>${fmt(values.reduce((a, b) => a + b, 0))}</strong>
 ${["sales", "orders"]
   .map((m) =>
     btn(
       "metric:" + m,
       m === "sales" ? "Sales" : "Orders",
       "",
       "aria-pressed=" + (m === metric)
     )
   )
   .join("")}</div>
 <div class="bars">${values
   .map(
     (v, i) =>
       `<button type="button" style="--h:${(100 * v) / max}%" aria-label="${day(
         rows[i].day
       )}, ${fmt(v)}"><span>${day(rows[i].day)} · ${fmt(v)}</span></button>`
   )
   .join("")}</div>
 <div class="line"><small>${day(rows[0].day)}</small><small>${day(
    rows.at(-1).day
  )}</small></div>
 </div>`;
}
function draftTitle(p) {
  const item = p.payload.items?.[0];
  if (item?.unitCost)
    return (
      "Order " +
      item.quantity +
      " " +
      item.itemName.replace(/(.+) \((.+)\)/, "$2 of $1").replace(/^l /, "L ")
    );
  return (
    {
      shift_optimisation: "Next week’s roster",
      review_response: "Guest reply",
      churn_prevention: "Win-back campaign",
      kitchen_coach: "Kitchen brief",
      demand_forecast: "Demand forecast",
    }[p.agent] || p.summary
  );
}
function draftRow(p) {
  const payload = p.payload || {},
    items = payload.items || [],
    cost = items.reduce((s, i) => s + i.quantity * (i.unitCost || 0), 0),
    ready = isProposalReady(p);
  const subtitle = ready
    ? payload.audienceCount
      ? `${runName(p.agent)} · ${payload.audienceCount} guests · ${
          payload.discountPercent || 15
        }% off`
      : payload.peakHour
      ? `${runName(p.agent)} · Peak ${payload.peakHour}`
      : payload.rating
      ? `${runName(p.agent)} · ${payload.rating}★ draft ready`
      : `${runName(p.agent)} · Awaiting approval`
    : `${runName(p.agent)} · Missing details`;
  return btn(
    "draft:" + p.proposal_id,
    `<span>${esc(draftTitle(p))}<small>${esc(subtitle)}</small></span>${
      cost ? euro(cost) : ""
    }${icon("ChevronRight")}`,
    agents[p.agent]?.[1],
    'class="row"'
  );
}
function receipt() {
  const o = state.order || { orderNumber: "", customerName: "Guest" };
  return `<div class="paper"><div class="line"><strong>Preparing your order</strong>${icon(
    "ChefHat"
  )}</div>
 <p>About ${o.preparationTime} minutes of prep time at Oberkampf.</p>
 ${o.items
   .map(
     (i) =>
       `<div class="line"><span>${i.quantity} × ${esc(i.name)}</span>${euro(
         i.price / 100
       )}</div>`
   )
   .join("")}
 <hr><div class="line"><strong>Order total</strong>${euro(
   o.total
 )}</div></div>`;
}
function exchange(t) {
  const steps = t.steps || [];
  const run = !guest && state.history.find((r) => r.run_id === steps[0]?.id);
  const summary =
    state.live && t.reply
      ? t.reply
      : t.agent && run && !t.reply
      ? agents[t.agent][2](run.output) + "."
      : t.order
      ? "The kitchen has your order."
      : t.reply;
  const relatedSteps = steps.map((s) => s.id);
  const related = (state.queue || []).filter((p) =>
    t.agent
      ? relatedSteps.includes(p.payload.run_id)
      : t.inventory && p.agent === "inventory_reorder"
  );
  return `<article><div class="question">${esc(t.q)}</div>
 <div class="answer"><img alt="MaSoVa" src="symbol.svg"><div>
 ${
   !guest
     ? btn(
         "timeline:" + t.turn_id,
         `${
           steps.length > 1 ? steps.length + " steps" : runName(steps[0].agent)
         } · ${steps.reduce((n, s) => n + s.ms, 0)} ms${icon("ChevronRight")}`,
         "",
         'class="source"'
       )
     : ""
 }
 ${state.live ? live.traceBar(t) : ""}
 <div class="reply">${formatReply(summary || t.reply || "Run complete.")}</div>
 ${state.live ? live.facts(t) : ""}
 ${t.metric ? plot(t.metric) : ""}
 ${t.order && !state.live ? receipt() : ""}
 ${
   t.failed
     ? btn("retry:" + t.turn_id, "Retry", "RotateCw", 'class="action"')
     : ""
 }
 ${
   t.queue
     ? btn("queue", "Review decisions", "ListChecks", 'class="action"')
     : ""
 }
 ${
   related.length
     ? `<div class="related">${related.map(draftRow).join("")}</div>`
     : ""
 }
 </div></div></article>`;
}
function drawThread() {
  const log = $("#thread");
  log.innerHTML = turns.map(exchange).join("");
  document.body.classList.toggle("active", !!turns.length);
  chrome();
}
function revealLatest() {
  $("#thread article:last-child")?.scrollIntoView({
    block: "start",
    behavior: noMotion.matches ? "instant" : "smooth",
  });
}
function start(q) {
  const dock = $("#dock"),
    old = dock.getBoundingClientRect();
  document.body.classList.add("active");
  $("#thread").insertAdjacentHTML(
    "beforeend",
    `<article><div class="question">${esc(
      q
    )}</div><div class="pending"><img alt="" src="symbol.svg">Checking with Oberkampf…</div></article>`
  );
  animate(
    dock,
    {
      transform: `translateY(${old.top - dock.getBoundingClientRect().top}px)`,
    },
    440
  );
  revealLatest();
}
let abort;
async function ask(q, agent) {
  if (!q || busy) return;
  busy = true;
  modal.close();
  if (!agent) {
    input.value = "";
    input.oninput();
  }
  abort = new AbortController();
  start(q);
  if (state.live) live.begin(agent);
  if (state.live) {
    const send = $(".send");
    send.type = "button";
    send.setAttribute("aria-label", "Stop response");
    send.innerHTML = '<span class="stop"></span>';
    send.onclick = () => abort.abort();
  }
  document.body.classList.add("running");
  try {
    await api({ name: "turn", message: q, specialist: agent || "" });
    state = await api();
    turns = state.turns;
    drawThread();
    animate($("#thread article:last-child .answer"), {
      opacity: 0,
      transform: "translateY(5px)",
    });
    revealLatest();
    if (matchMedia("(pointer:fine)").matches)
      input.focus({ preventScroll: true });
  } catch (e) {
    drawThread();
    input.value = q;
    resize();
    notice(e.name === "AbortError" ? "Response stopped" : e.message);
  } finally {
    abort = null;
    if (state.live) live.finish();
    busy = false;
    document.body.classList.remove("running");
  }
}
function panel(title, html, { palette = false } = {}) {
  modal.classList.toggle("palette", palette);
  const body = $("#sheet");
  body.innerHTML = palette
    ? html
    : `<div class="line top">${
        stack.length > 1
          ? btn("back", "", "ArrowLeft", 'aria-label="Go back"')
          : ""
      }<h2 id="title">${esc(title)}</h2>${btn(
        "close",
        "",
        "X",
        'aria-label="Close"'
      )}</div><div id="content">${html}</div>`;
  if (!modal.open) modal.showModal();
  else if (!palette)
    animate($("#content"), { opacity: 0, transform: "translateX(8px)" }, 200);
  modal.scrollTop = 0;
}
function runPanel(id) {
  const r = [...state.history, ...Object.values(state.runs)].find(
    (item) => item.run_id === id
  );
  if (!r || guest !== (r.agent === "support_chat"))
    return panel(
      "Run unavailable",
      "This record is outside the recent history."
    );
  const out = r.output || {};
  const summary = agents[r.agent]
    ? agents[r.agent][2](out)
    : out.reply || r.summary;
  const steps = r.reasoning_trace || [];
  panel(
    runName(r.agent),
    `<small>${esc(r.status)} · ${Math.round(r.latency_ms)} ms · ${new Date(
      r.timestamp
    ).toLocaleString()}</small>
 <p>${esc(summary)}</p>
 <h3>Tool execution</h3>
 ${
   steps
     .map(
       (s) =>
         `<details><summary>${esc(s.tool_name)} · ${esc(
           s.result_status
         )}</summary><p>${esc(
           s.result_summary || "No summary recorded."
         )}</p></details>`
     )
     .join("") || "<small>No tool steps recorded.</small>"
 }
 ${
   !guest && r.calls?.length
     ? "<h3>Local API requests</h3>" +
       r.calls
         .map(
           (c) => `<code>${esc(c.method)} ${esc(c.path)} · ${c.ms} ms</code>`
         )
         .join("")
     : ""
 }
 <h3>Run ID</h3><code>${esc(id)}</code>
 ${
   guest
     ? ""
     : state.queue
         .filter((p) => p.payload.run_id === id)
         .map(draftRow)
         .join("")
 }
 ${
   agents[r.agent]
     ? btn("execute:" + r.agent, "Run again", "Play", 'class="action"')
     : ""
 }`
  );
}
function draftDetails(p) {
  const payload = p.payload || {};
  const items = payload.items || [];
  if (items.length) {
    return items
      .map(
        (i) =>
          `<div class="line item"><span>${esc(i.itemName || i.name || "Item")}<small>${
            i.unitCost
              ? i.quantity + " × " + euro(i.unitCost)
              : esc(i.date || i.role || "")
          }</small></span>${
            i.unitCost
              ? euro(i.quantity * i.unitCost)
              : i.startTime
              ? esc(i.startTime) + " – " + esc(i.endTime)
              : i.newPrice
              ? euro(i.newPrice)
              : ""
          }</div>`
      )
      .join("");
  }
  if (p.agent === "kitchen_coach" && (payload.brief || payload.message)) {
    const m = payload.metrics || {};
    const stats = m.ticket_count != null
      ? `<div class="draftStats"><div><strong>${esc(
          m.ticket_count
        )}</strong><small>Orders</small></div><div><strong>${esc(
          m.completed ?? "—"
        )}</strong><small>Completed</small></div><div><strong>${
          m.avg_prep_minutes ? esc(Number(m.avg_prep_minutes).toFixed(1)) + "m" : "—"
        }</strong><small>Avg prep</small></div></div>`
      : "";
    return `${stats}<div class="draftPreview"><p>${esc(
      payload.brief || payload.message
    )}</p>${
      payload.tip
        ? `<small class="draftTip"><strong>Coaching tip:</strong> ${esc(
            payload.tip
          )}</small>`
        : ""
    }</div>`;
  }
  if (p.agent === "churn_prevention" && payload.message) {
    return `<div class="draftStats"><div><strong>${esc(
      payload.audienceCount ?? "—"
    )}</strong><small>Target guests</small></div><div><strong>${esc(
      (payload.discountPercent ?? 15) + "%"
    )}</strong><small>Offer</small></div><div><strong>${esc(
      (payload.expiresInDays ?? 7) + "d"
    )}</strong><small>Validity</small></div></div>
    <div class="draftPreview"><small>Guest message</small><p>${esc(
      payload.message
    )}</p>${
      payload.featuredItems?.length
        ? `<small class="draftTip">Featured: ${esc(
            payload.featuredItems.join(", ")
          )}</small>`
        : ""
    }</div>`;
  }
  if (p.agent === "review_response" && (payload.draftResponse || payload.message)) {
    return `<div class="draftPreview">${
      payload.reviewText
        ? `<small>${esc(payload.rating || "")}★ Guest review</small><blockquote>${esc(
            payload.reviewText
          )}</blockquote>`
        : ""
    }<small>Draft manager reply</small><p>${esc(
      payload.draftResponse || payload.message
    )}</p></div>`;
  }
  if (p.agent === "demand_forecast" && (payload.topHours?.length || payload.message)) {
    const rows = (payload.topHours || [])
      .map(
        (h) =>
          `<div class="line item"><span>${esc(h.hour)}<small>${esc(
            payload.forecastDate || "Tomorrow"
          )}</small></span><strong>${esc(h.predictedUnits)} units</strong></div>`
      )
      .join("");
    return `<div class="draftStats"><div><strong>${esc(
      payload.count ?? "—"
    )}</strong><small>Forecast slots</small></div><div><strong>${esc(
      payload.totalPredictedUnits ?? "—"
    )}</strong><small>Projected units</small></div><div><strong>${esc(
      payload.peakHour || "—"
    )}</strong><small>Peak hour</small></div></div>${rows}`;
  }
  if (payload.message) {
    return `<div class="draftPreview"><p>${esc(payload.message)}</p></div>`;
  }
  return "";
}
function draftPanel(id) {
  const p = state.queue.find((p) => p.proposal_id === id);
  if (!p) return panel("Decision recorded", "This draft is no longer pending.");
  const ready = isProposalReady(p);
  panel(
    draftTitle(p),
    `<div class="draftMeta"><small>${runName(p.agent)} · Oberkampf</small><span class="riskPill">${esc(
      riskLabel(p)
    )}</span></div>
 <p>${esc(
   ready
     ? p.rationale || p.summary
     : "The specialist returned an incomplete proposal. It can’t be approved."
 )}</p>
 ${draftDetails(p)}
 ${btn("run:" + p.payload.run_id, "Inspect run", "Activity", 'class="action"')}
 <p class="impactNote">Changes apply only to the temporary demo store.</p>
 <div class="line">${btn("reject:" + id, "Decline")}${btn(
      "approve:" + id,
      "Approve",
      "Check",
      'class="dark" ' + (ready ? "" : "disabled")
    )}</div>`
  );
}
function commandPalette() {
  const items = guest
    ? [
        { group: "Orders", label: "Order for pickup", hint: "Browse Oberkampf menu", icon: "Utensils", act: "rail:menu" },
        { group: "Orders", label: "Your pickups", hint: "Track live pickup milestones", icon: "ShoppingBag", act: "rail:orders" },
        { group: "Ask", label: "Track my order", hint: "Check pickup status & ETA", icon: "Bike", act: "ask:Track my order" },
        { group: "Ask", label: "Store hours", hint: "Oberkampf opening times", icon: "Clock3", act: "ask:Store hours" },
        { group: "Store", label: "Oberkampf details", hint: "Hours, local time & pickup info", icon: "MapPin", act: "store" },
        ...(state.live ? [{ group: "Session", label: "Live session info", hint: "Groq GPT-OSS 120B & test store details", icon: "CircleHelp", act: "about" }] : []),
        { group: "Workspace", label: "Switch to Fleet operations", hint: "Open store operations desk", icon: "Layers", act: "nav:#store" },
      ]
    : [
        ...names.map((n) => ({
          group: "Specialists",
          label: "Run " + runName(n),
          hint: state.runs[n] ? agents[n][2](state.runs[n].output) : "Run on current store data",
          icon: agents[n][1],
          act: "execute:" + n,
        })),
        { group: "Specialists", label: "Run all seven specialists", hint: "Full Oberkampf operational sweep", icon: "Layers", act: "execute:all" },
        { group: "Workspace", label: `Decisions (${state.queue.length})`, hint: "Review and approve pending drafts", icon: "ListChecks", act: "queue" },
        { group: "Workspace", label: "Activity log", hint: "Inspect runs, turns & applied decisions", icon: "History", act: "activity" },
        { group: "Store", label: "Oberkampf details", hint: "Hours, kitchen load & sales today", icon: "MapPin", act: "store" },
        ...(state.live
          ? [
              { group: "Store", label: "Open Kitchen queue", hint: "Live active Oberkampf tickets", icon: "ChefHat", act: "rail:kitchen" },
              { group: "Store", label: "Open Paris fleet stores", hint: "Compare all 24 Paris locations", icon: "Store", act: "rail:stores" },
              { group: "Session", label: "Live session info", hint: "Groq GPT-OSS 120B & simulation assumptions", icon: "CircleHelp", act: "about" },
            ]
          : []),
        { group: "Workspace", label: "Switch to Customer support", hint: "Open guest menu & pickup desk", icon: "MessageCircle", act: "nav:#guest" },
      ];
  panel(
    "Command palette",
    `<div class="paletteHead">${icon(
      "Layers"
    )}<input id="paletteQuery" type="search" placeholder="Jump to a specialist, view, or action…" aria-label="Filter commands" autocomplete="off"><kbd>Esc</kbd></div>
    <div id="paletteList" role="listbox" aria-label="Commands"></div>
    <div class="paletteFoot"><span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Run</span><span><kbd>⌘ K</kbd> Shortcuts</span></div>`,
    { palette: true }
  );
  const query = $("#paletteQuery");
  const list = $("#paletteList");
  let activeIdx = 0;
  let visible = items;
  function renderList() {
    const q = query.value.trim().toLowerCase();
    visible = q
      ? items.filter((i) => (i.group + " " + i.label + " " + i.hint).toLowerCase().includes(q))
      : items;
    activeIdx = Math.max(0, Math.min(activeIdx, visible.length - 1));
    list.innerHTML =
      visible
        .map(
          (item, i) =>
            `<button type="button" role="option" aria-selected="${
              i === activeIdx
            }" class="paletteItem${i === activeIdx ? " selected" : ""}" data-cmd="${esc(
              item.act
            )}">${icon(item.icon)}<span><strong>${esc(
              item.label
            )}</strong><small>${esc(item.group)} · ${esc(
              item.hint
            )}</small></span>${icon("ArrowRight")}</button>`
        )
        .join("") || '<p class="paletteEmpty">No matching commands.</p>';
  }
  function runItem(cmd) {
    if (!cmd) return;
    modal.close();
    if (cmd.startsWith("nav:")) {
      location.hash = cmd.slice(4);
      return;
    }
    if (cmd.startsWith("rail:") && state.live) {
      live.openTab(cmd.slice(5));
      return;
    }
    act(cmd);
  }
  query.oninput = () => {
    activeIdx = 0;
    renderList();
  };
  query.onkeydown = (e) => {
    if (e.key === "ArrowDown" && visible.length) {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % visible.length;
      renderList();
      list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp" && visible.length) {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + visible.length) % visible.length;
      renderList();
      list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && visible[activeIdx]) {
      e.preventDefault();
      runItem(visible[activeIdx].act);
    }
  };
  list.onclick = (e) => {
    const b = e.target.closest("[data-cmd]");
    if (b) runItem(b.dataset.cmd);
  };
  renderList();
  query.focus({ preventScroll: true });
}
function openPanel(action) {
  const [name, id] = action.split(":");
  if (!modal.open) stack = [];
  stack.push(action);
  if (name === "shortcuts") return commandPalette();
  if (state.live && live.show(action)) return;
  if (name === "memory")
    return panel(
      "Conversation",
      `<p>The transcript holds 12 exchanges. Clearing it starts a fresh session and keeps the activity log.</p>${turns
        .map(
          (t) =>
            `<details><summary>${esc(t.q)}</summary>${esc(t.reply)}</details>`
        )
        .join("")}${btn(
        "reset",
        "Clear conversation",
        "Trash2",
        'class="action"'
      )}`
    );
  if (name === "timeline" && !guest) {
    const t = turns.find((t) => t.turn_id === id);
    return panel(
      "Execution",
      `<p>${esc(t.q)}</p>` +
        t.steps
          .map((s) => {
            const r = state.history.find((r) => r.run_id === s.id);
            const text = `<span>${runName(s.agent)}<small>${esc(s.status)} · ${
              s.ms
            } ms${
              r ? " · " + r.tools_used.length + " tool calls" : ""
            }</small></span>`;
            return r
              ? btn(
                  "run:" + s.id,
                  text + icon("ChevronRight"),
                  "Activity",
                  'class="row"'
                )
              : `<div class="row line">${text}</div>`;
          })
          .join("") +
        (state.live ? live.evidence(t) : "") +
        `<h3>Turn ID</h3><code>${esc(t.turn_id)}</code>`
    );
  }
  if (name === "run" && !guest) return runPanel(id);
  if (guest)
    return panel(
      "Order #" + state.order.orderNumber.split("-").pop(),
      receipt() +
        btn("ask:Track my order", "Track my order", "Bike", 'class="action"')
    );
  if (name === "store")
    return panel(
      "Oberkampf",
      `<p>Paris, 11ᵉ arrondissement</p><p>${esc(
        state.runs.brief.output.reply
      )}</p>${btn(
        "run:" + state.runs.brief.run_id,
        "Inspect briefing",
        "Layers"
      )}${btn("refresh", "Refresh briefing", "RotateCw", 'class="action"')}`
    );
  if (name === "queue")
    return panel(
      "Decisions",
      state.queue
        .slice()
        .sort(
          (a, b) =>
            Number(isProposalReady(b)) -
            Number(isProposalReady(a))
        )
        .map(draftRow)
        .join("") || "No pending drafts."
    );
  if (name === "draft") return draftPanel(id);
  if (name === "activity")
    return panel(
      "Activity",
      (state.live
        ? turns
            .slice()
            .reverse()
            .map((t) =>
              btn(
                "timeline:" + t.turn_id,
                `<span>${esc(t.q)}<small>${new Date(
                  t.timestamp * 1000
                ).toLocaleTimeString()} · ${t.steps.length} ${
                  t.steps.length === 1 ? "step" : "steps"
                }</small></span>`,
                "MessageCircle",
                'class="row"'
              )
            )
            .join("") ||
          "<p>Ask a question or run a specialist to see the results here.</p>"
        : "") +
        (state.decisions?.length
          ? `<h3>Decisions</h3>` +
            state.decisions
              .map((d) =>
                btn(
                  "run:" + d.run_id,
                  `<span>${runName(d.agent)} · ${
                    d.action === "approve" ? "Approved" : "Declined"
                  }<small>${new Date(d.timestamp * 1000).toLocaleString()} · ${
                    d.applied ? "Applied" : "Recorded"
                  }</small></span>${icon("ChevronRight")}`,
                  "ListChecks",
                  'class="row"'
                )
              )
              .join("") +
            "<h3>Agent runs</h3>"
          : "") +
        state.history
          .filter((r) => r.agent !== "support_chat")
          .map((r) =>
            btn(
              "run:" + r.run_id,
              `<span>${runName(r.agent)}<small>${new Date(
                r.timestamp
              ).toLocaleString()}</small></span>${esc(r.status)}${icon(
                "ChevronRight"
              )}`,
              "Activity",
              'class="row"'
            )
          )
          .join("")
    );
  if (name === "agents")
    return panel(
      "Run a specialist",
      names
        .map((n) =>
          btn(
            "execute:" + n,
            `<span>${runName(n)}<small>${esc(
              state.runs[n]
                ? agents[n][2](state.runs[n].output)
                : "Run on current store data"
            )}</small></span>${icon("Play")}`,
            agents[n][1],
            'class="row"'
          )
        )
        .join("") +
        btn("execute:all", "Run all seven", "Layers", 'class="action"')
    );
}
async function act(action, b) {
  const [name, id] = action.split(":");
  if (name === "close") return modal.close();
  if (name === "reconnect") return page();
  if (busy) return;
  if (name === "back") {
    stack.pop();
    return openPanel(stack.pop());
  }
  if (name === "ask") return ask(id);
  if (name === "retry") return ask(turns.find((t) => t.turn_id === id).q);
  if (name === "execute" && !guest)
    return ask(id === "all" ? "Run all specialists" : "Run " + runName(id), id);
  if (name === "metric") {
    const el = b.closest(".plot"),
      binding = b.closest("article");
    const turn =
      turns[Array.from($("#thread").children).indexOf(b.closest("article"))];
    turn.metric = id;
    const heights = Array.from(
      el.querySelectorAll(".bars button"),
      (x) => x.offsetHeight
    );
    el.outerHTML = plot(id);
    const current = binding.querySelector(".plot");
    if (!noMotion.matches)
      current
        .querySelectorAll(".bars button")
        .forEach((bar, i) =>
          bar.animate(
            [
              { height: heights[i] + "px" },
              { height: bar.offsetHeight + "px" },
            ],
            { duration: 340, easing: "ease-out" }
          )
        );
    current.querySelector("[aria-pressed=true]").focus({ preventScroll: true });
    return;
  }
  if (["approve", "reject", "reset", "refresh"].includes(name)) {
    if (guest && name !== "reset") return;
    busy = true;
    try {
      const r = await api({ name, id });
      if (name === "reset") {
        input.value = "";
        input.oninput();
      }
      state = await api();
      turns = state.turns;
      drawThread();
      modal.close();
      if (name === "reset")
        animate($("#stage"), { opacity: 0, transform: "translateY(6px)" });
      notice(
        name === "reset"
          ? "Conversation cleared"
          : name === "refresh"
          ? "Briefing refreshed"
          : r.applied
          ? "Applied in the demo store"
          : "Decision recorded"
      );
    } catch (e) {
      modal.close();
      notice(e.message);
    } finally {
      busy = false;
    }
    return;
  }
  openPanel(action);
}
document.addEventListener("click", (e) => {
  if (e.target === modal) modal.close();
  const b = e.target.closest("[data-act]");
  if (b) act(b.dataset.act, b);
  if (busy && e.target.closest("a")) e.preventDefault();
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!busy) openPanel("shortcuts");
  }
  if (
    e.target === input &&
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.isComposing
  ) {
    e.preventDefault();
    $("form").requestSubmit();
  }
});
$("form").onsubmit = (e) => {
  e.preventDefault();
  ask(input.value.trim());
};
window.onhashchange = () => {
  if (busy) {
    history.replaceState(null, "", guest ? "#guest" : "#store");
    return;
  }
  page();
};
try {
  await page();
} catch (e) {
  notice(e.message);
}
