import { directory, inspector } from "./specialists.js?v=11";
const $ = (s) => document.querySelector(s);
const stages = {
  DISPATCHED: "On the way",
  RECEIVED: "Received",
  PREPARING: "Preparing",
  READY: "Ready",
  COMPLETED: "Collected",
  CANCELLED: "Cancelled",
  DELIVERED: "Delivered",
  SERVED: "Served",
};
const next = {
  RECEIVED: "Start prep",
  PREPARING: "Mark ready",
  READY: "Hand over",
};
const tools = {
  get_menu_items: "Reading the menu",
  get_order_status: "Checking your order",
  get_store_hours: "Checking opening hours",
  list_low_stock: "Checking stock",
  read_kitchen_metrics: "Reading the kitchen queue",
  read_order_metrics: "Calculating sales",
  compare_store_performance: "Comparing stores",
  list_pending_proposals: "Checking decisions",
};
const categories = {
  PIZZA: "Pizza",
  COMBO: "Combos",
  SIDES: "Sides",
  BEVERAGE: "Drinks",
  DESSERT: "Dessert",
};
const time = (t) => t.slice(11, 16);
const storeName = (n) => n.replace(/^MaSoVa (Paris )?(\d+(er|e) )?/, "");
let current,
  guest,
  state,
  notify,
  panel,
  icon,
  esc,
  euro,
  btn,
  interval,
  inFlight = false,
  basket = {},
  category = "PIZZA",
  activeTab = "flow",
  placing = false;
const service = () => (guest ? "/service/customer" : "/service/fleet");
const set = (el, html) => {
  if (!el || el.sourceMarkup === html) return;
  el.innerHTML = html;
  el.sourceMarkup = html;
};
function order(o, controls = false) {
  const active = Object.keys(next).indexOf(o.status);
  const progress = ["Received", "Preparing", "Ready", "Collected"];
  const eta =
    active < 0
      ? "Collected"
      : active === 2
      ? "Ready for pickup"
      : "Estimated pickup at " + time(o.due);
  return `<section class="pickup">
  <div class="line"><strong>Pickup #${esc(o.number)}</strong><span>${
    stages[o.status]
  }</span></div>
  ${
    controls
      ? '<div class="track">' +
        progress
          .map((_, i) => '<u class="' + (i <= active ? "lit" : "") + '"></u>')
          .join("") +
        "</div>"
      : '<ol class="milestones">' +
        progress
          .map(
            (label, i) =>
              '<li class="' +
              (active < 0 || i <= active ? "reached" : "") +
              '">' +
              label +
              "</li>"
          )
          .join("") +
        "</ol>"
  }
  <p>${o.items.map((i) => esc(i.quantity + " × " + i.name)).join(", ")}</p>
  <div class="line"><small>${eta}</small>${euro(o.total)}</div>
  ${
    controls && next[o.status]
      ? button("advance", next[o.status], o.number + "," + o.status)
      : ""
  }
 </section>`;
}
function button(k, label, v = "", cls = "") {
  return `<button type="button" class="${cls}" data-service="${k}" data-value="${esc(
    v
  )}">${label}</button>`;
}
function controls(i) {
  const total = basket[i.id] || 0;
  return `<div class="stepper">${
    total
      ? button("minus", "−", i.id).replace(
          "<button ",
          '<button aria-label="Remove one ' + esc(i.name) + '" '
        ) +
        "<b>" +
        total +
        "</b>"
      : ""
  }${button("plus", "+", i.id).replace(
    "<button ",
    '<button aria-label="Add ' +
      esc(i.name) +
      '" ' +
      (total >= 10 ? "disabled " : "")
  )}</div>`;
}
function renderBasket() {
  const quantity = Object.values(basket).reduce((n, q) => n + q, 0);
  const sum =
    state.menu.reduce((n, i) => n + i.price * (basket[i.id] || 0), 0) / 100;
  set(
    $("#basket"),
    quantity
      ? button(
          "checkout",
          `Review pickup (${quantity}) <span>${euro(sum)}</span>`,
          "",
          "cta"
        )
      : "<small>Test orders only. No payment required.</small>"
  );
}
function items() {
  const query = $("#findDish").value.trim().toLowerCase();
  const cats = [...new Set(state.menu.map((i) => i.category))];
  set(
    $("#filters"),
    cats
      .map((c) =>
        choice("category", categories[c] || esc(c), c, !query && c === category)
      )
      .join("")
  );
  set(
    $("#dishes"),
    state.menu
      .filter((i) =>
        query
          ? (i.name + " " + i.description).toLowerCase().includes(query)
          : i.category === category
      )
      .map(
        (i) =>
          `<div class="dish"><button type="button" class="dishName" data-service="dish" aria-expanded="false"><strong>${esc(
            i.name
          )}${icon("ChevronDown")}</strong><small>${euro(
            i.price / 100
          )}</small><span>${esc(
            i.description || "No description available."
          )}</span></button>${controls(i)}</div>`
      )
      .join("") || "<p>No menu items match your search.</p>"
  );
  renderBasket();
}
function checkout() {
  const rows = state.menu.filter((i) => basket[i.id]);
  if (!rows.length) {
    $("dialog").close();
    return;
  }
  const total = rows.reduce((n, i) => n + i.price * basket[i.id], 0);
  panel(
    "Review pickup",
    `<p>Oberkampf · Paris 11ᵉ</p>${rows
      .map(
        (i) =>
          `<div class="dish"><div><strong>${esc(i.name)}</strong><small>${euro(
            (i.price * basket[i.id]) / 100
          )}</small></div>${controls(i)}</div>`
      )
      .join("")}
 <p>This sends a test ticket to Fleet operations. No payment or real order will be placed.</p>
 ${button(
   "place",
   `Place test order <span>${euro(total / 100)}</span>`,
   "",
   "cta"
 )}`
  );
}
let mode = "overview",
  selected = "",
  ui,
  job,
  opener;
const narrow = matchMedia("(max-width:980px)");
const reduced = matchMedia("(prefers-reduced-motion:reduce)");
const aside = () => $("#service");
function animateIn(el, back = false) {
  if (!reduced.matches)
    el?.animate(
      [
        { opacity: 0, transform: "translateX(" + (back ? -10 : 10) + "px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 260, easing: "cubic-bezier(.2,.75,.2,1)" }
    );
}
function chart(values, labels, fmt) {
  const max = Math.max(1, ...values),
    step = 320 / Math.max(1, values.length - 1);
  const path = values
    .map((n, i) => {
      const y = 77 - (n / max) * 67,
        x = i * step;
      return i
        ? "C" +
            (x - step * 0.56) +
            " " +
            (77 - (values[i - 1] / max) * 67) +
            " " +
            (x - step * 0.44) +
            " " +
            y +
            " " +
            x +
            " " +
            y
        : "M0 " + y;
    })
    .join(" ");
  return `<div class="spark"><svg viewBox="0 0 320 80" preserveAspectRatio="none" aria-hidden="true">
 <defs><linearGradient id="volumeTint" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#436aff" stop-opacity=".24"/><stop offset="1" stop-color="#436aff" stop-opacity=".01"/></linearGradient></defs>
 <path d="M0 10H320 M0 44H320 M0 77H320" stroke="#e7ebf4" stroke-width="1" stroke-dasharray="2 4"/>
 <path d="${path} L320 80H0Z" fill="url(#volumeTint)" stroke="none"/>
 <path d="${path}" stroke="#325fed" stroke-width="2" vector-effect="non-scaling-stroke"/>
 </svg>
 ${values
   .map(
     (n, i) =>
       `<span aria-hidden="true" style="left:${
         (100 * i) / Math.max(1, values.length - 1)
       }%;--y:${(77 - (n / max) * 67) * 1.25}%;--shift:${Math.max(
         -100,
         (-i * 100) / Math.max(1, values.length - 1)
       )}%"><b>${esc(labels[i] + " · " + fmt(n))}</b></span>`
   )
   .join("")}
 <input type="range" min="0" max="${values.length - 1}" value="${
    values.length - 1
  }" aria-label="Inspect chart" aria-valuetext="${esc(
    labels.at(-1) + " · " + fmt(values.at(-1))
  )}">
 </div><div class="axis"><small>${labels[0]}</small><small>${
    labels[Math.floor(values.length / 2)]
  }</small><small>${labels.at(-1)}</small></div>`;
}
function highlight(el, index) {
  el.querySelector(".point")?.classList.remove("point");
  const point = el.querySelectorAll("span")[index];
  point.classList.add("point");
  const slider = el.querySelector("input");
  slider.value = index;
  slider.setAttribute("aria-valuetext", point.textContent);
}
document.addEventListener("pointermove", (e) => {
  const el = e.target.closest(".spark");
  if (!el) return;
  const rect = el.getBoundingClientRect();
  highlight(
    el,
    Math.round(
      Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) *
        el.querySelector("input").max
    )
  );
});
document.addEventListener("input", (e) => {
  if (e.target.matches(".spark input"))
    highlight(e.target.parentNode, e.target.value);
});
document.addEventListener("focusin", (e) => {
  if (e.target.matches(".spark input"))
    highlight(e.target.parentNode, e.target.value);
});
function choice(action, label, value, pressed) {
  return button(action, label, value).replace(
    "<button ",
    '<button aria-pressed="' + pressed + '" '
  );
}
function layout(animate = false, back = false) {
  const old = aside();
  const focus = old.contains(document.activeElement);
  const direction = document.activeElement.matches(".previous")
    ? ".previous"
    : document.activeElement.matches(".next")
    ? ".next"
    : null;
  const prevPos = $(".railToggle")?.style.getPropertyValue("--pos");
  const prevKind = $(".railToggle button")?.dataset.value;
  const segments = guest
    ? [
        ["menu", "Utensils", "Menu"],
        ["orders", "ShoppingBag", "Pickups"],
      ]
    : [
        ["overview", "Activity", "Service"],
        ["agents", "Layers", "Agents"],
      ];
  old.innerHTML = `<div class="serviceHead"><div class="railToggle" style="--pos:${
    mode === segments[0][0] ? 0 : 1
  }">${segments
    .map(([k, g, title]) =>
      choice(
        "mode",
        icon(g) + title + (k === "orders" ? '<span id="badge"></span>' : ""),
        k,
        k === mode
      )
    )
    .join("")}</div>
 <button type="button" aria-label="Close sidebar" title="Close sidebar" data-service="hide">${icon(
   narrow.matches ? "X" : "PanelLeft"
 )}</button></div>
 <div id="railBody"></div>`;
  const content = $("#railBody");
  const toggle = $(".railToggle");
  if (
    animate &&
    prevKind === segments[0][0] &&
    prevPos !== toggle.style.getPropertyValue("--pos")
  ) {
    const dest = toggle.style.getPropertyValue("--pos");
    toggle.style.setProperty("--pos", prevPos);
    toggle.getBoundingClientRect();
    toggle.style.setProperty("--pos", dest);
  }
  if (guest) {
    if (mode === "menu") {
      content.innerHTML = `<div class="illustration forno"><h2>Order for pickup</h2><small>Oberkampf · Paris 11ᵉ</small></div><div id="activePickup"></div>
    <label class="lookup"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="M15 15L21 21"/></svg><input id="findDish" type="search" aria-label="Search menu" placeholder="Find a dish or ingredient"></label><div id="filters"></div><div id="dishes"></div><div id="basket" class="railFoot"></div>`;
      items();
      $("#findDish").oninput = () => {
        items();
        $("#dishes").scrollTop = 0;
      };
    } else
      content.innerHTML =
        '<div class="scrollPane"><div class="sectionIntro"><h2>Your pickups</h2><small>Oberkampf · Paris 11ᵉ</small></div><div class="pickups"></div></div><div class="railFoot">' +
        button(
          "mode",
          "Order for pickup" + icon("ArrowRight"),
          "menu",
          "primaryRail"
        ) +
        "</div>";
  } else if (mode === "agents") {
    content.innerHTML = selected
      ? inspector(selected, state, current, job, ui)
      : directory(state, job, ui);
  } else {
    content.innerHTML = `<div id="hero"></div><div id="pulse"></div>
  <div class="tabs">${[
    ["flow", "Feed"],
    ["kitchen", "Kitchen"],
    ["stores", "Stores"],
  ]
    .map(([k, v]) => choice("tab", v, k, activeTab === k))
    .join("")}</div>
  <div id="feed"></div><div class="serviceStatus"><span id="status"></span>
  <label>Speed<select aria-label="Simulation pace"><option value="0">Paused</option><option value="1">1×</option><option value="5">5×</option><option value="15">15×</option></select></label></div>`;
    $("#service select").onchange = (e) =>
      mutate({ pace: Number(e.target.value) });
  }
  paint();
  if (animate)
    animateIn(
      direction ? $(".inspector") : content,
      back || direction === ".previous"
    );
  if (focus && direction && $(direction)) {
    $(direction).focus({ preventScroll: true });
    return;
  }
  if (focus)
    (selected ? $(".backAgents") : $(".railToggle [aria-pressed=true]"))?.focus(
      { preventScroll: true }
    );
}
function overview(c) {
  const active = c.stores.reduce((n, s) => n + s.active, 0);
  const sum = c.flow.reduce((n, v) => n + v, 0);
  set(
    $("#hero"),
    `<div class="illustration paris"><h2>Paris fleet</h2><small>${active} active · ${c.stores.length} stores</small></div>`
  );
  const max = Math.max(1, ...c.stores.map((s) => s.active));
  const pulse = $("#pulse");
  const [hour, minute] = time(c.now).split(":").map(Number);
  const labels = c.flow.map((_, i) =>
    new Date((hour * 60 + minute - c.flow.length + 1 + i) * 60000)
      .toISOString()
      .slice(11, 16)
  );
  if (
    !pulse.firstChild ||
    (!pulse.contains(document.activeElement) && !pulse.matches(":hover"))
  )
    set(
      pulse,
      '<div class="pulseText"><strong>' +
        sum +
        "</strong> orders in 30 min</div>" +
        chart(c.flow, labels, (v) => v + (v === 1 ? " order" : " orders"))
    );
  $("#service select").value = c.pace;
  set(
    $("#status"),
    '<i class="' +
      (c.pace ? "on" : "") +
      '"></i>' +
      time(c.now) +
      " Paris · " +
      (c.pace ? "Simulated" : "Paused")
  );
  const feed = $("#feed");
  let html = "";
  if (activeTab === "flow") {
    html = c.events
      .map(
        (e) =>
          `<div class="event" data-seq="${esc(
            e.number + e.status
          )}"><div class="eventIcon ${e.status}">${icon(
            {
              RECEIVED: "ReceiptText",
              PREPARING: "ChefHat",
              READY: "ShoppingBag",
              CANCELLED: "X",
              DISPATCHED: "Bike",
            }[e.status] || "CircleCheck"
          )}</div><div><strong>${esc(storeName(e.name))}</strong><small>#${esc(
            e.number
          )} · ${stages[e.status]}</small></div><time>${e.at.slice(
            11,
            19
          )}</time></div>`
      )
      .join("");
  } else if (activeTab === "kitchen") {
    html =
      '<div class="resultTitle"><h4>Oberkampf · ' +
      c.tickets.length +
      " active</h4>" +
      button(
        "detail",
        "Kitchen agent" + icon("ArrowRight"),
        "kitchen_coach",
        "textLink"
      ) +
      "</div>" +
      c.orders
        .filter((o) => next[o.status])
        .map((o) => order(o, true))
        .join("") +
      c.tickets
        .filter((t) => t.channel !== "PICKUP")
        .sort((a, b) => a.due.localeCompare(b.due))
        .map(
          (t) =>
            `<div class="event"><div><strong>#${esc(t.number)} · ${
              stages[t.status]
            }</strong><small>${esc(
              t.items.map((i) => i.quantity + " × " + i.name).join(", ")
            )}</small></div><time class="${
              t.due < c.now ? "late" : ""
            }">Due ${time(t.due)}</time></div>`
        )
        .join("") +
      (!c.tickets.length ? "<p>The kitchen queue is clear.</p>" : "");
  } else {
    html =
      '<div class="resultTitle"><h4>Orders today</h4><small>Completed sales</small></div>' +
      c.stores
        .map(
          (s) =>
            `<div class="event storeRow"><div><strong>${esc(
              storeName(s.name)
            )}</strong><small>${s.active} active · ${
              s.orders
            } placed</small><div class="loadBar"><span style="width:${
              (100 * s.active) / max
            }%"></span></div></div><time>${euro(s.sales)}</time></div>`
        )
        .join("");
  }
  const before = feed.firstElementChild?.dataset.seq;
  if (activeTab === "flow" && feed.scrollTop > 4 && before) return;
  if (feed.dataset.content !== html) {
    const focus = feed.contains(document.activeElement)
      ? document.activeElement.dataset.value
      : null;
    feed.innerHTML = html || "<p>Waiting for orders.</p>";
    feed.dataset.content = html;
    if (focus)
      Array.from(feed.querySelectorAll("button"))
        .find((b) => b.dataset.value === focus)
        ?.focus({ preventScroll: true });
    if (
      activeTab === "flow" &&
      before &&
      before !== feed.firstElementChild?.dataset.seq &&
      !reduced.matches
    )
      feed.firstElementChild?.animate(
        [
          { opacity: 0, transform: "translateY(-7px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 320, easing: "ease-out" }
      );
  }
}
function paint() {
  const c = current;
  if ($(".clock"))
    $(".clock").textContent =
      time(c.now) + " Paris · " + (c.pace ? c.pace + "×" : "paused");
  if (guest) {
    const active = c.orders.filter((o) => next[o.status]);
    set($("#badge"), active.length ? String(active.length) : "");
    if (mode === "orders") {
      set(
        $(".pickups"),
        c.orders.map((o) => order(o)).join("") ||
          '<div class="illustration forno"></div><p>Place your first pickup order to track it here.</p>'
      );
    } else {
      const o = active[0];
      set(
        $("#activePickup"),
        o
          ? button(
              "mode",
              icon("ShoppingBag") +
                "Pickup #" +
                esc(o.number) +
                " · " +
                stages[o.status] +
                icon("ChevronRight"),
              "orders",
              "pickupLink"
            )
          : ""
      );
    }
  } else if (mode === "overview") overview(c);
  else if (selected === "kitchen_coach") {
    const counts = $("#insight").querySelectorAll(".datum b");
    ["RECEIVED", "PREPARING", "READY"].forEach((s, i) =>
      set(counts[i], String(c.tickets.filter((t) => t.status === s).length))
    );
  }
}
let revision = 0;
async function update() {
  if (inFlight || document.hidden) return;
  const id = revision;
  inFlight = true;
  try {
    const r = await fetch(service(), { cache: "no-store" });
    if (!r.ok) throw Error();
    const next = await r.json();
    if (id !== revision) return;
    const old = current.orders[0],
      latest = next.orders[0];
    current = next;
    if (
      guest &&
      old &&
      old.number === latest?.number &&
      old.status !== latest.status
    )
      notify("Pickup #" + old.number + " · " + stages[latest.status]);
    paint();
  } catch {
    if (id !== revision) return;
    if ($(".clock")) $(".clock").textContent = "Reconnecting…";
    if ($("#status")) $("#status").textContent = "Reconnecting…";
  } finally {
    inFlight = false;
  }
}
async function mutate(body) {
  if (placing) return;
  const view = guest;
  placing = true;
  revision++;
  try {
    const r = await fetch(service(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Studio": "local" },
      body: JSON.stringify(body),
    });
    if (!r.ok)
      throw Error(
        r.status === 409
          ? "This order has already changed."
          : "Couldn’t update the test store."
      );
    const data = await r.json();
    if (data.number) {
      basket = {};
      if (view === guest) {
        $("dialog").close();
        showRail("orders");
        notify("Pickup #" + data.number + " sent to the kitchen");
      }
    } else if (data.status)
      notify("Pickup #" + body.number + " · " + stages[data.status]);
  } catch (e) {
    notify(e.message);
  } finally {
    placing = false;
    revision++;
    update();
  }
}
function syncOverlay() {
  const isOpen = narrow.matches
    ? document.body.classList.contains("railOpen")
    : !document.body.classList.contains("railClosed");
  const modal = narrow.matches && isOpen;
  for (const el of document.querySelectorAll("header,main,footer"))
    el.inert = modal;
  aside().inert = !isOpen;
  if (!isOpen) aside().setAttribute("aria-hidden", "true");
  else aside().removeAttribute("aria-hidden");
  aside().setAttribute("role", modal ? "dialog" : "complementary");
  if (modal) aside().setAttribute("aria-modal", "true");
  else aside().removeAttribute("aria-modal");
}
narrow.addEventListener("change", () => {
  if (!aside()) return;
  if (narrow.matches) document.body.classList.remove("railOpen");
  $(".serviceHead>button").innerHTML = icon(narrow.matches ? "X" : "PanelLeft");
  syncOverlay();
});
function hideRail() {
  document.body.classList.remove("railOpen");
  document.body.classList.toggle("railClosed", !narrow.matches);
  syncOverlay();
  if (opener?.isConnected && opener.getClientRects().length)
    opener.focus({ preventScroll: true });
  else $(".showRail")?.focus({ preventScroll: true });
}
function showRail(tab = "", key = "") {
  const was = mode,
    prev = selected;
  if (!aside().contains(document.activeElement))
    opener = document.activeElement;
  document.body.classList.add("railOpen");
  document.body.classList.remove("railClosed");
  if (tab) {
    selected = "";
    if (guest) mode = tab === "orders" ? "orders" : "menu";
    else if (tab === "agents") {
      mode = "agents";
      selected = key;
    } else {
      mode = "overview";
      if (tab !== "overview") activeTab = tab;
    }
  }
  syncOverlay();
  if (prev !== selected || was !== mode || tab === "kitchen")
    layout(true, !!prev && !selected);
  if (
    !aside().contains(document.activeElement) &&
    (narrow.matches || tab === "agents")
  )
    $(".railToggle [aria-pressed=true]").focus({ preventScroll: true });
}
export function openTab(tab) {
  showRail(tab);
}
export function begin(agent) {
  if (!agent) {
    if (narrow.matches && document.body.classList.contains("railOpen"))
      hideRail();
    return;
  }
  job = { done: {}, label: "Starting…", active: agent };
  showRail("agents", agent === "all" ? "" : agent);
  layout();
}
export function finish() {
  if (!job) return;
  job = null;
  if (mode === "agents") layout(true);
}
function progress(e) {
  if (!job) return;
  if (e.event === "started") {
    job.active = e.agent;
    job.label = ui.agents[e.agent]
      ? "Running " + ui.agents[e.agent][0] + "…"
      : "Preparing the briefing…";
  } else if (e.event === "finished") job.done[e.step.agent] = e.step.status;
  else return;
  if (mode === "agents" && !selected) layout();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-service]");
  if (!b) return;
  const { service: k, value: v } = b.dataset;
  if (k === "hide") hideRail();
  if (k === "mode") showRail(v);
  if (k === "agents") showRail("agents");
  if (k === "detail") showRail("agents", v);
  if (k === "rail") {
    if ($("dialog")?.open) $("dialog").close();
    showRail(v);
    if (guest && v === "menu") $("#findDish")?.focus();
  }
  if (k === "tab") {
    activeTab = v;
    if (mode !== "overview") showRail("overview");
    else {
      for (const t of document.querySelectorAll(".tabs button"))
        t.setAttribute("aria-pressed", t.dataset.value === v);
      $("#feed").scrollTop = 0;
      paint();
      animateIn($("#feed"));
    }
  }
  if (k === "dish") {
    b.setAttribute("aria-expanded", b.getAttribute("aria-expanded") !== "true");
  }
  if (k === "category") {
    $("#findDish").value = "";
    category = v;
    items();
    $("#filters [aria-pressed=true]")?.focus({ preventScroll: true });
    $("#dishes").scrollTop = 0;
    animateIn($("#dishes"));
  }
  if (k === "checkout") checkout();
  if (k === "place") mutate({ basket });
  if (k === "advance") {
    const [number, expected] = v.split(",");
    mutate({ number, expected });
  }
  if (k === "plus" || k === "minus") {
    if (k === "plus" && !basket[v] && Object.keys(basket).length >= 12)
      return notify("Choose up to 12 different dishes.");
    basket[v] = Math.min(10, (basket[v] || 0) + (k === "plus" ? 1 : -1));
    if (!basket[v]) delete basket[v];
    if ($("#dishes")) {
      const step = Array.from($("#dishes").querySelectorAll(".stepper")).find(
        (el) => el.querySelector("button").dataset.value === v
      );
      if (step) step.outerHTML = controls(state.menu.find((i) => i.id === v));
      renderBasket();
    }
    if ($("dialog").open) checkout();
    const scope = $("dialog").open ? $("dialog") : $("#dishes");
    const focus = Array.from(scope.querySelectorAll(".stepper button")).filter(
      (btn) => btn.dataset.value === v
    );
    (focus.find((btn) => btn.dataset.service === k) || focus[0])?.focus({
      preventScroll: true,
    });
  }
});
document.addEventListener("keydown", (e) => {
  if (!aside() || $("dialog").open) return;
  if (
    e.key === "Escape" &&
    (document.body.classList.contains("railOpen") || aside().contains(e.target))
  )
    hideRail();
});
export function mount(view, data, helpers) {
  const changed = guest !== view;
  guest = view;
  state = data;
  current = state.live;
  revision++;
  ({ notify, panel, icon, esc, euro, btn } = helpers);
  ui = { ...helpers, button, chart };
  if (!$("#service")) {
    document.body.classList.add("live");
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div id="shade" data-service="hide"></div><aside id="service" aria-label="Workspace sidebar"></aside>'
    );
  }
  if (changed) {
    document.body.classList.toggle("supportMode", guest);
    activeTab =
      !guest && current.orders.some((o) => o.status !== "COMPLETED")
        ? "kitchen"
        : "flow";
    document.body.classList.remove("railOpen");
    const latest = state.turns.at(-1);
    selected = !guest && ui.agents[latest?.agent] ? latest.agent : "";
    mode = guest
      ? current.orders.some((o) => next[o.status])
        ? "orders"
        : "menu"
      : activeTab !== "kitchen" && (selected || latest?.steps.length > 1)
      ? "agents"
      : "overview";
    if (
      !guest &&
      new URLSearchParams(location.search).get("sidebar") === "agents" &&
      !aside().children.length
    ) {
      selected = "";
      mode = "agents";
    }
    if (mode !== "agents") selected = "";
    syncOverlay();
    layout();
  } else if (mode === "agents") layout();
  else paint();
  clearInterval(interval);
  interval = setInterval(update, 2000);
  $(".location").outerHTML = btn(
    "store",
    "Oberkampf",
    "MapPin",
    'class="location" title="Store details"'
  );
  $("nav").insertAdjacentHTML(
    "beforeend",
    button(
      "rail",
      icon("PanelLeft") + "<span>" + (guest ? "Menu" : "Sidebar") + "</span>",
      "",
      "showRail"
    ).replace(
      "<button ",
      '<button aria-label="' + (guest ? "Open menu" : "Open sidebar") + '" '
    )
  );
  $(
    "footer"
  ).innerHTML = `<button type="button" class="footSession" data-act="about" title="Live session details"><i></i>Groq · GPT-OSS 120B</button><span class="footStore">Test store</span><span class="clock"></span>${btn(
    "shortcuts",
    "Shortcuts <kbd>⌘ K</kbd>"
  )}`;
  $("h1").textContent = guest
    ? "What can I help you with?"
    : "What needs attention?";
  $("textarea").placeholder = guest
    ? "Ask about your order, menu or pickup…"
    : "Ask about service, sales or the fleet…";
  $("#ideas").innerHTML = (
    guest
      ? [
          ["Track my order", "Bike"],
          ["What’s vegetarian?", "Pizza"],
          ["Store hours", "Clock3"],
        ]
      : [
          ["Brief me on service", "NotebookText"],
          ["Compare stores", "ChartSpline"],
          ["Check stock", "Package"],
        ]
  )
    .map(([q, g]) => btn("ask:" + q, q, g))
    .join("");
  if (guest)
    $("#tools button").outerHTML = button(
      "rail",
      icon("ShoppingBag") + "New order",
      "menu",
      "newOrder"
    );
  $("#tools .send").insertAdjacentHTML(
    "beforebegin",
    '<button type="button" class="model" data-act="about" title="Live session details">GPT-OSS 120B ' +
      icon("CircleHelp") +
      "</button>"
  );
  paint();
}
function storePanel() {
  const s = current.store || {
    name: "MaSoVa Paris Oberkampf",
    district: "Paris 11ᵉ",
    opens: "09:00",
    closes: "22:00",
    overloadThreshold: 15,
  };
  const focus = (current.stores || []).find((row) => row.focus);
  const active = current.tickets ? current.tickets.length : 0;
  const threshold = s.overloadThreshold || 15;
  const pct = Math.min(100, Math.round((100 * active) / threshold));
  const paceLabel = current.pace ? `${current.pace}× simulated` : "Paused";
  if (guest) {
    const openPickup = (current.orders || []).find((o) => next[o.status]);
    panel(
      "Oberkampf",
      `<small>${esc(s.name)} · ${esc(s.district)}</small>
      <div class="draftStats">
        <div><strong>${esc(s.opens)} – ${esc(s.closes)}</strong><small>Hours (Paris)</small></div>
        <div><strong>${esc(time(current.now))}</strong><small>Local time</small></div>
      </div>
      ${
        openPickup
          ? `<div class="draftPreview"><small>Active pickup</small><p>Pickup #${esc(
              openPickup.number
            )} · ${esc(stages[openPickup.status])} (est. ${esc(
              time(openPickup.due)
            )})</p></div>`
          : "<p>Order wood-fired pizzas, sides, and drinks for local test pickup. No payment is collected.</p>"
      }
      <div class="line">
        ${button("rail", icon("Utensils") + "Browse menu", "menu", "action")}
        ${button("rail", icon("ShoppingBag") + "Your pickups", "orders", "action")}
      </div>`
    );
    return;
  }
  panel(
    "Oberkampf",
    `<small>${esc(s.name)} · ${esc(s.district)} · ${esc(s.opens)}–${esc(
      s.closes
    )} · ${esc(time(current.now))} (${esc(paceLabel)})</small>
    <div class="draftStats">
      <div><strong>${active}</strong><small>Active tickets</small></div>
      <div><strong>${focus ? focus.orders : "—"}</strong><small>Orders today</small></div>
      <div><strong>${focus ? euro(focus.sales) : "—"}</strong><small>Completed sales</small></div>
    </div>
    <div class="loadCard">
      <div class="line"><span>Kitchen load</span><small>${active} / ${threshold} overload threshold</small></div>
      <div class="loadBar"><span style="width:${pct}%"></span></div>
    </div>
    <div class="line">
      ${button("rail", icon("ChefHat") + "Open kitchen", "kitchen", "action")}
      ${btn("execute:kitchen_coach", "Run Kitchen Coach", "Play", 'class="action"')}
    </div>`
  );
}
export function show(action) {
  if (action === "about") {
    panel(
      "Live session",
      `<p>Each chat request uses GPT-OSS 120B on Groq with read-only tools. Messages and relevant test data are sent to Groq.</p><p>The local test store simulates 24 restaurants in Paris. It runs at real time by default. Change the pace in Fleet operations.</p><p>Daily demand assumptions range from 82 to 222 orders per store before weekday adjustments. Menu, inventory and historical sales are synthetic. No payments are collected.</p>`
    );
    return true;
  }
  if (action === "agents" && !guest) {
    $("dialog").close();
    showRail("agents");
    return true;
  }
  if (action === "store") {
    storePanel();
    return true;
  }
  if (action === "order") {
    $("dialog").close();
    showRail(guest ? "orders" : "kitchen");
    return true;
  }
  return false;
}
export function traceBar(t) {
  const trace = t.steps.flatMap((s) => s.evidence || []);
  if (!trace.length) return "";
  const totalMs = Math.round(
    trace.reduce((sum, step) => sum + (Number(step.duration_ms) || 0), 0)
  );
  const label =
    trace.length === 1
      ? (tools[trace[0].tool_name] || trace[0].tool_name.replaceAll("_", " "))
      : `Checked ${trace.length} live sources`;
  const rows = trace
    .map(
      (e, idx) =>
        `<div class="traceStep"><span>${idx + 1}. ${esc(
          tools[e.tool_name] || e.tool_name.replaceAll("_", " ")
        )}</span><small>${esc(Math.round(e.duration_ms || 0))} ms</small></div>`
    )
    .join("");
  return `<details class="traceBar"><summary><i></i><span>${esc(
    label
  )}</span><small>${totalMs} ms</small>${icon(
    "ChevronDown"
  )}</summary><div class="traceSteps">${rows}${
    !guest
      ? btn("timeline:" + t.turn_id, "Inspect full trace", "ArrowRight", 'class="traceInspect"')
      : ""
  }</div></details>`;
}
export function evidence(t) {
  return t.steps
    .flatMap((s) => s.evidence || [])
    .map(
      (e) =>
        `<details><summary>${esc(e.tool_name.replaceAll("_", " "))} · ${
          e.duration_ms
        } ms</summary><code>${esc(e.result_summary)}</code></details>`
    )
    .join("");
}
export function stream(e) {
  progress(e);
  const target = $(".pending");
  if (!target) return;
  if (e.event === "limit")
    target.textContent = "Groq is busy. Retrying in " + e.seconds + " seconds…";
  if (e.event === "model") target.textContent = "Working…";
  if (e.event === "tool")
    target.textContent = (tools[e.name] || "Checking the store") + "…";
  if (e.event === "text") {
    target.classList.add("writing");
    target.textContent = e.value.replaceAll("**", "");
  }
}

const copyIcon =
  '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2"/></svg>';
export function facts(t) {
  const trace = t.steps.flatMap((s) => s.evidence || []);
  const chips = [];
  if (t.agent && !guest)
    chips.push(
      button("detail", icon("Layers") + "View specialist", t.agent, "fact")
    );
  for (const step of trace) {
    if (step.tool_name === "read_kitchen_metrics") {
      const raw = step.result_summary;
      const n = raw.match(/"active":(\d+)/)?.[1];
      const load = raw.match(/"load":"([^"]+)"/)?.[1];
      if (n && load)
        chips.push(
          button(
            "rail",
            icon("ChefHat") +
              n +
              " active · " +
              (load === "high" ? "High load" : "Below threshold"),
            "kitchen",
            "fact"
          )
        );
    }
    if (step.tool_name === "get_order_status" && current.orders.length)
      chips.push(
        button("rail", icon("ShoppingBag") + "View pickups", "orders", "fact")
      );
  }
  return (
    '<div class="facts">' +
    [...new Set(chips)].join("") +
    '<button type="button" data-service="copy" aria-label="Copy reply" title="Copy reply">' +
    copyIcon +
    "</button></div>"
  );
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest('[data-service="copy"]');
  if (b) {
    try {
      await navigator.clipboard.writeText(
        b.closest(".answer").querySelector(".reply").innerText
      );
      b.innerHTML = icon("Check");
      setTimeout(() => (b.innerHTML = copyIcon), 1500);
    } catch {
      notify("Select the reply to copy it.");
    }
  }
});
