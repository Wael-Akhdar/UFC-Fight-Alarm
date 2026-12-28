import { parseEvent, prepare, label, signal } from "./logic.js";
import { headline, canArm, underway, highlights, search, replaceLeague, pollDelay } from "./schedule.js";
import { alarm } from "./alarm.js";

const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    toast(t("Stockage bloqué|Storage unavailable"));
  }
};
const params = new URLSearchParams(location.search);
let lang = params.get("lang") || read("lang", navigator.language.slice(0, 2));
if (!["en", "fr"].includes(lang)) lang = "fr";
const t = (s) => s.split("|")[lang === "en" ? 1 : 0] ?? s;
const icons = {
  volume: '<path d="M11 4 5 9H2v6h3l6 5zM15 9q3 3 0 6M18 5q7 7 0 14"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9M10 21h4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2.3c-1.3 1-2 1-2 2.7m0 3h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M20 10q0 5-8 12-8-7-8-12a8 8 0 1 1 16 0"/><circle cx="12" cy="10" r="2.7"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m4 12 5 5 11-11"/>',
  alarm: '<circle cx="12" cy="13" r="8"/><path d="m2 6 4-4m12 0 4 4M12 9v4l3 2m-9 4-2 3m14-3 2 3"/>',
  list: '<path d="M9 6h12m-12 6h12m-12 6h12M3 6h1m-1 6h1m-1 6h1"/>',
};
const icon = (name) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round">${icons[name]}</svg>`;
const sports = {
  all: "Tous|All",
  mma: "MMA",
  boxing: "Boxe|Boxing",
  kickboxing: "Kick-boxing|Kickboxing",
  muaythai: "Muay-thaï|Muay Thai",
};
const sportName = (e) => t(sports[e.sport] || "");
const weights = {
  Strawweight: "Pailles",
  Flyweight: "Mouches",
  Bantamweight: "Coqs",
  Featherweight: "Plumes",
  Lightweight: "Légers",
  Welterweight: "Mi-moyens",
  Middleweight: "Moyens",
  "Light Heavyweight": "Mi-lourds",
  Heavyweight: "Lourds",
};
function weight(f) {
  if (!f.weight || lang === "en") return f.weight;
  const [name, extra] = f.weight.split(" · ");
  const translated = weights[name.replace(/^W /, "")];
  return translated
    ? [translated + (name.startsWith("W ") ? " (F)" : ""), extra].filter(Boolean).join(" · ")
    : f.weight;
}
const city = (e) => (lang === "fr" && e.city === "Dubai" ? "Dubaï" : e.city);
let dateFormat, timeFormat;
const time = (ms) => timeFormat.format(ms);
const when = (f) => (f.est ? `${dateFormat.format(f.est)} · ≈ ${time(f.est)}` : "");
const status = (f) =>
  f.cardTimeOnly
    ? t("Début de soirée · |Show starts · ") + when(f)
    : {
        cancel: t("Annulé|Cancelled"),
        over: t("Terminé|Final"),
        live: f.entering
          ? t("Entrée des combattants|Walkouts")
          : t("En direct|Live") + (f.round ? ` · R${f.round} ${f.clock || ""}` : ""),
        next: t("Prochain combat|Up next"),
        time: t("Horaire estimé|Estimated time") + (f.est ? " · " + time(f.est) : ""),
      }[f.signal] ||
      when(f) ||
      t("Horaire à confirmer|Time to be confirmed");
const btn = (action, text, classes = "", id = "", accessibility = "") =>
  `<button class="${classes}" data-action="${action}" data-id="${esc(id)}" ${accessibility ? `aria-label="${esc(accessibility)}" title="${esc(accessibility)}"` : ""}>${text}</button>`;
let data,
  selectedID,
  featured,
  sport = "all",
  currentDialog,
  loading = false,
  failed = false,
  timer,
  refreshAt;
const savedWatches = read("watches", []);
const watches = Array.isArray(savedWatches) ? savedWatches : [];
const findEvent = (id) => data?.events.find((e) => e.fights.some((f) => f.id === id));
const findFight = (id) => findEvent(id)?.fights.find((f) => f.id === id);
const watchFor = (f) => watches.find((w) => w.fight === f.id);
const modal = $("#modal");
const sw = "serviceWorker" in navigator ? navigator.serviceWorker.register("/sw.js").catch(() => null) : null;
const supportsPush = () => sw && "PushManager" in window && "Notification" in window && data?.vapid;

// Live polling should leave focused controls, images and dialog scroll position intact.
const previous = new WeakMap();
function populate(element, markup) {
  if (previous.get(element) === markup) return;
  previous.set(element, markup);
  const focused = element.contains(document.activeElement) && document.activeElement.dataset;
  element.innerHTML = markup;
  if (focused?.action) {
    const button = [...element.querySelectorAll("[data-action]")].find(
      ({ dataset }) => dataset.action === focused.action && dataset.id === focused.id,
    );
    button?.focus({ preventScroll: true });
  }
}

function toast(text) {
  $("#toast").textContent = text;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("#toast").textContent = ""), 4000);
}

function translate() {
  document.documentElement.lang = lang;
  dateFormat = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", weekday: "short" });
  timeFormat = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" });
  document.title = "Ringside · " + t("Programme|Schedule");
  document.querySelectorAll("[data-t]").forEach((node) => {
    const text = t(node.dataset.t);
    node.innerHTML = (node.dataset.icon ? icon(node.dataset.icon) : "") + `<span>${text}</span>`;
    if (node.matches("button")) node.setAttribute("aria-label", text);
  });
  $("#language").textContent = t("EN|FR");
  $("#language").setAttribute("aria-label", t("EN · Switch to English|FR · Passer en français"));
  $("#timezone").innerHTML = icon("clock") + esc(dateFormat.resolvedOptions().timeZone.replaceAll("_", " "));
  $("#magnifier").innerHTML = icon("search");
  $("#query").placeholder = t("Combattant, ville, ligue…|Fighter, city, league…");
  $("#query").setAttribute("aria-label", t("Rechercher un combat|Search for a fight"));
  $("#hero").setAttribute("aria-label", t("À la une|Featured"));
  $("#sports").setAttribute("aria-label", t("Filtrer par sport|Filter by sport"));
  $("#sports").innerHTML = Object.entries(sports)
    .map(([key, name]) => btn("filter", t(name), "", key))
    .join("");
  render();
}

function art(e, f, hero = false) {
  const poster = f === e.fights.at(-1) && e.artwork;
  const illustration =
    typeof poster === "string" && poster.startsWith("/assets/")
      ? t("Illustration du combat|Fight illustration")
      : "";
  const small =
    illustration && poster !== "/assets/paul-doumbe.webp" ? poster.replace(".webp", "-small.webp") : null;
  const pictures = poster ? [poster] : f.photos || [];
  return `<div class="art ${esc(e.sport)}" ${illustration ? `title="${illustration}"` : ""}>
    <span aria-hidden="true">${esc(e.league)}</span>
    ${pictures
      .filter(Boolean)
      .map(
        (src) =>
          `<img src="${esc(src)}" ${small ? `srcset="${esc(small)} 680w, ${esc(src)} 1440w" sizes="${hero ? "(max-width: 740px) 100vw, 780px" : "(max-width: 680px) 95vw, 395px"}"` : ""} class="${poster ? "poster" : "head"}" alt="" ${hero ? 'fetchpriority="high"' : 'loading="lazy" decoding="async" fetchpriority="low"'}>`,
      )
      .join("")}</div>`;
}
document.addEventListener(
  "error",
  (event) => {
    if (event.target.matches?.(".art img")) event.target.remove();
  },
  true,
);

const wakeLabel = () => t("Me réveiller pour ce combat|Wake me for this fight");
const wakeButton = (f, classes) => btn("arm", icon("alarm"), classes, f.id, wakeLabel() + " · " + label(f));

function hero(e, index, total) {
  const f = headline(e);
  const show = canArm(e, f);
  const names = f.names.map(esc);
  const live = underway(e);
  return `${art(e, f, true)}
    <div class="feature">
      <div class="eyebrow"><strong class="${live ? "live" : ""}">${live ? t("En direct|Live") : t("À la une|Featured")}</strong><span>${esc(e.league)}</span><span>${sportName(e)}</span></div>
      <h1 class="${f.names.some((n) => n.length > 15) ? "long" : ""}">${names.join(" <em>VS</em><br>")}</h1>
      <div class="meta"><span>${icon("calendar")} ${esc(status(f))}</span>
        ${e.city ? `<span>${icon("pin")} ${esc(city(e))}</span>` : ""}
        ${e.broadcast ? `<span class="place">${esc(e.broadcast)}</span>` : ""}</div>
      <div class="actions">
        ${show ? btn("arm", icon("alarm") + wakeLabel(), "accent", f.id) : ""}
        ${btn("card", icon("list") + `<span>${t("Voir la carte|Fight card")}</span>`, show ? "secondary" : "accent", f.id, t("Voir la carte|Fight card"))}
      </div>
    </div>
    ${
      total > 1
        ? `<div class="pager"><span><b>${String(index + 1).padStart(2, "0")}</b> / ${String(total).padStart(2, "0")}</span>
    ${btn("prev", icon("left"), "circle", "", t("Précédent|Previous"))}${btn("next", icon("right"), "circle", "", t("Suivant|Next"))}</div>`
        : ""
    }`;
}

function tile({ event: e, fight: f }) {
  const names = f.names.map((n) =>
    esc(
      n.endsWith("Saint Denis")
        ? "Saint Denis"
        : n
            .replace(/ Jr\.$/, "")
            .split(" ")
            .at(-1),
    ),
  );
  const details = [
    city(e),
    f === headline(e)
      ? e.fights.length + t(e.fights.length > 1 ? " combats| fights" : " combat| fight")
      : weight(f),
  ];
  return `<article class="tile">
    <div class="preview">${art(e, f)}
    <div class="league">${esc(e.league)}<span>${sportName(e)}</span></div></div>
    <div class="info"><div class="kicker">${esc(status(f))}</div>
      ${btn("card", names.join(" <em>VS</em> "), "title", f.id)}
      <small>${esc(details.filter(Boolean).join(" · "))} ${icon("arrow")}</small>
    </div>
    ${canArm(e, f) ? wakeButton(f, "circle") : ""}
  </article>`;
}

function renderGrid() {
  const query = $("#query").value.trim();
  for (const el of $("#sports").children) el.setAttribute("aria-pressed", el.dataset.id === sport);
  if (!data) return;
  const results = search(data.events, featured, sport, query);
  const filtering = query || sport !== "all";
  $("#scheduleTitle").textContent = query ? t("Résultats|Results") : t("À venir|Upcoming");
  const count = results.length + t(results.length === 1 ? " résultat| result" : " résultats| results");
  if ($("#matchCount").textContent !== count) $("#matchCount").textContent = count;
  populate(
    $("#grid"),
    results.map(tile).join("") ||
      `<div class="empty">${filtering ? t("Aucun combat trouvé.|No fights found.") + btn("reset", t("Effacer les filtres|Clear filters")) : t("D’autres cartes seront annoncées prochainement.|More cards coming soon.")}</div>`,
  );
}

function render() {
  $("#watches b")?.remove();
  if (watches.length) $("#watches").insertAdjacentHTML("beforeend", `<b>${watches.length}</b>`);
  $("#warning").textContent = failed
    ? t("Connexion interrompue. Nouvelle tentative automatique…|Connection lost. Retrying…")
    : data?.missing.length
      ? t("Direct indisponible · |Live updates unavailable · ") + data.missing.join(", ").toUpperCase()
      : "";
  if (data) {
    const events = highlights(data.events);
    const index = Math.max(
      0,
      events.findIndex((e) => e.id === selectedID),
    );
    featured = events[index];
    $("#hero").hidden = !events.length;
    $("#hero").setAttribute("aria-busy", "false");
    if (events.length) populate($("#hero"), hero(events[index], index, events.length));
  } else if (failed) {
    $("#hero").hidden = true;
    $("#hero").setAttribute("aria-busy", "false");
  }
  renderGrid();
}

function sheet(title, content, kicker = "Ringside") {
  populate(
    $(".sheet"),
    `<div class="sheetHeader"><div><div class="kicker">${esc(kicker)}</div><h2 id="sheetTitle">${esc(title)}</h2></div>
    ${btn("close", icon("close"), "circle", "", t("Fermer|Close"))}</div>
    ${content}<div id="feedback" role="status"></div>`,
  );
  if (!modal.open) {
    $("#feedback").textContent = "";
    modal.showModal();
  }
}

function fightRow(e, f, selected) {
  const watch = watchFor(f);
  const available = canArm(e, f);
  const notify = watch
    ? btn(
        "remove",
        icon("check"),
        "circle active",
        watch.id,
        t("Annuler la notification|Cancel notification") + " · " + label(f),
      )
    : available && supportsPush()
      ? btn("push", icon("bell"), "circle", f.id, t("Recevoir une notification|Notify me") + " · " + label(f))
      : "";
  return `<div class="row ${selected ? "target" : ""}"><div>
    ${f === headline(e) ? `<div class="kicker">${t("Tête d’affiche|Main event")}</div>` : ""}
    <b>${f.names.map(esc).join(" <em>vs</em> ")}</b>
    <small>${esc([status(f), weight(f)].filter(Boolean).join(" · "))}</small>
    ${f.records?.some(Boolean) ? `<small>${esc(f.records.join(" / "))}</small>` : ""}
    </div>${notify}${available ? wakeButton(f, "circle accent") : ""}</div>`;
}

function fightList(e, id) {
  const fights = e.fights.slice().reverse();
  const segments = { prelims: t("Préliminaires|Prelims"), early: t("Premiers préliminaires|Early prelims") };
  return fights
    .map((f, i) => {
      const heading = f.cardSegment !== fights[i - 1]?.cardSegment && segments[f.cardSegment];
      return (heading ? `<h3 class="kicker">${heading}</h3>` : "") + fightRow(e, f, f.id === id);
    })
    .join("");
}

function showCard(id, refresh = false) {
  const e = findEvent(id);
  if (!e) {
    if (refresh) sheet(t("Carte indisponible|Card unavailable"), "");
    return;
  }
  currentDialog = id;
  const target = id !== headline(e)?.id;
  const tracking = e.tracking === "results" && !e.stale;
  sheet(
    e.name,
    `<p>${esc([e.venue, city(e), e.broadcast].filter(Boolean).join(" · "))}</p>
    ${
      tracking
        ? `<div class="legend"><span>${icon("alarm")} ${t("Réveil|Alarm")}</span>${supportsPush() ? `<span>${icon("bell")} Notification</span>` : ""}</div>`
        : `<p class="warn">${t("Réveil indisponible sans suivi en direct.|A live feed is required for alarms.")}</p>`
    }
    ${fightList(e, target ? id : null)}
    <p class="note">${t("Horaires estimés. |Estimated times. ")}<a href="${esc(e.source)}" target="_blank" rel="noopener noreferrer">${t("Consulter la source|View source")} ↗</a>
    ${e.artwork?.startsWith("/assets/") ? t(" · Visuel d’illustration| · Illustrative artwork") : ""}</p>`,
    e.league + " · " + sportName(e),
  );
  if (refresh) return;
  modal.scrollTop = 0;
  if (target) $(".target")?.scrollIntoView({ block: "center" });
}

function showWatches() {
  currentDialog = null;
  sheet(
    t("Mes alertes|My alerts"),
    watches.length
      ? watches
          .map(
            (
              w,
            ) => `<div class="row"><div><b>${esc(w.title)}</b><small>${esc(when(findFight(w.fight) || w))}</small></div>
    ${btn("remove", t("Supprimer|Remove"), "", w.id)}</div>`,
          )
          .join("")
      : `<p>${
          supportsPush()
            ? t(
                "Aucune alerte. Touche la cloche à côté d’un combat pour recevoir une notification.|No alerts yet. Tap the bell next to a fight to get a notification.",
              )
            : t(
                "Les notifications sont indisponibles ici. Tu peux activer le réveil depuis le programme.|Notifications are unavailable here. Set a fight alarm from the schedule.",
              )
        }</p>`,
  );
}
function help() {
  currentDialog = null;
  sheet(
    t("Créer une alarme|Set an alarm"),
    `<p>${t("Touche|Tap")} <strong>${wakeLabel()}</strong>${t(", puis <strong>Autoriser</strong> si demandé.|, then <strong>Allow</strong> if prompted.")}</p>`,
    t("Aide|Help"),
  );
}

async function updateWatch(button, remove, id) {
  button.disabled = true;
  const feedback = $("#feedback");
  try {
    let body = { id };
    const fight = findFight(id);
    if (!remove) {
      if (!fight || !canArm(findEvent(id), fight)) throw new Error();
      if ((await Notification.requestPermission()) !== "granted") throw new Error("denied");
      if (!(await sw)) throw new Error();
      const registration = await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ||
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: data.vapid,
        }));
      body = {
        fight: id,
        lang,
        target: { channel: "web", liveOnly: true, subscription: subscription.toJSON() },
      };
    }
    const r = await fetch("/api/alerts", {
      method: remove ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) throw new Error();
    if (remove) {
      const index = watches.findIndex((w) => w.id === id);
      if (index >= 0) watches.splice(index, 1);
    } else watches.push({ id: (await r.json()).id, fight: id, title: label(fight), est: fight.est });
    save("watches", watches);
    render();
    if (modal.open && feedback.isConnected) {
      if (currentDialog) showCard(currentDialog, true);
      else showWatches();
    }
    const text = remove
      ? t("Notification supprimée|Notification removed")
      : t("Notification activée|Notification enabled");
    if (modal.open) $("#feedback").textContent = text;
    else toast(text);
  } catch (err) {
    feedback.textContent =
      err.message === "denied"
        ? t("Autorise les notifications dans les réglages.|Enable notifications in settings.")
        : t(
            "Échec de la demande. Vérifie la connexion et réessaie.|Request failed. Check your connection and try again.",
          );
  } finally {
    button.disabled = false;
  }
}

function move(delta) {
  const list = highlights(data.events);
  if (list.length < 2) return;
  const i = Math.max(
    0,
    list.findIndex((e) => e.id === selectedID),
  );
  selectedID = list[(i + delta + list.length) % list.length].id;
  render();
}

function reset() {
  sport = "all";
  $("#query").value = "";
  $("#sports").scrollLeft = 0;
  renderGrid();
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === "prev" || action === "next") move(action === "next" ? 1 : -1);
  if (action === "filter") {
    sport = id;
    renderGrid();
  }
  if (action === "reset") {
    reset();
    $("#query").focus();
  }
  if (action === "close") modal.close();
  if (action === "card") showCard(id);
  if (action === "push" || action === "remove") updateWatch(button, action === "remove", id);
  if (action === "arm") {
    const f = findFight(id);
    if (!f || !canArm(findEvent(id), f)) return showCard(id);
    modal.close();
    clock.arm(f);
  }
});

let startTouch;
$("#hero").addEventListener(
  "touchstart",
  (event) => {
    startTouch = event.touches.length === 1 && !event.target.closest("button") ? event.touches[0] : null;
  },
  { passive: true },
);
$("#hero").addEventListener(
  "touchend",
  (event) => {
    if (!startTouch || !data) return;
    const point = event.changedTouches[0];
    const dx = startTouch.clientX - point.clientX;
    if (Math.abs(dx) > 52 && Math.abs(dx) > 2 * Math.abs(startTouch.clientY - point.clientY))
      move(Math.sign(dx));
    startTouch = null;
  },
  { passive: true },
);
document.addEventListener("keydown", (event) => {
  if (
    event.key !== "/" ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.target === $("#query") ||
    document.querySelector("dialog[open]")
  )
    return;
  event.preventDefault();
  $("#query").focus();
});
modal.onclick = (e) => {
  if (e.target === modal) modal.close();
};
$("#language").onclick = () => {
  lang = t("en|fr");
  save("lang", lang);
  if (params.has("lang")) {
    params.set("lang", lang);
    history.replaceState(null, "", "?" + params);
  }
  translate();
};
$("#query").oninput = renderGrid;
$("#program").onclick = () => {
  selectedID = null;
  reset();
  render();
  window.scrollTo(0, 0);
};
$("#watches").onclick = showWatches;
$("#help").onclick = help;
$("#refresh").onclick = () => load(true);

async function fallback(league, now) {
  const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
  const res = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/mma/${league}/scoreboard?dates=${ymd(now - 864e5)}-${ymd(now + 45 * 864e5)}`,
    { cache: "no-store", signal: AbortSignal.timeout(3500) },
  );
  if (!res.ok) throw new Error();
  return (await res.json()).events
    .map((e) => prepare(parseEvent(e, league), now))
    .filter((e) => e.fights.length);
}

function display(next) {
  next.events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  data = next;
  clock.update(data);
  const count = watches.length;
  for (let i = count - 1; i >= 0; i--) {
    if (
      watches[i].est + 43200000 < Date.now() ||
      ["over", "live", "cancel"].includes(findFight(watches[i].fight)?.signal)
    )
      watches.splice(i, 1);
  }
  if (watches.length !== count) save("watches", watches);
  if (clock.armed && featured) return;
  render();
  if (modal.open && currentDialog) showCard(currentDialog, true);
  if (params.has("fight") && !clock.armed && findEvent(params.get("fight"))) {
    showCard(params.get("fight"));
    params.delete("fight");
  }
}

function scheduleRefresh() {
  clearTimeout(timer);
  if (document.hidden && !clock.armed) return;
  const delay = failed ? (clock.armed ? 4000 : 15000) : Math.max(0, refreshAt - Date.now());
  timer = setTimeout(load, delay);
}

async function load(force = false) {
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  $("#refresh").disabled = true;
  try {
    const response = await fetch("/api/events", {
      cache: force ? "no-cache" : "default",
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) throw new Error();
    const next = await response.json();
    refreshAt = Date.now() + pollDelay(response.headers, next);
    failed = false;
    // Results for an armed fight must never wait for a different league's fallback.
    display(next);
    await Promise.all(
      next.missing.map(async (league) => {
        if (!["ufc", "pfl"].includes(league)) return;
        try {
          const events = await fallback(league, next.now);
          if (events.length) display(replaceLeague(data, league, events));
        } catch {
          // Keep the dated card visible without advertising live tracking.
        }
      }),
    );
  } catch {
    failed = true;
    clock.update(null);
    if (data) {
      data.events.forEach((e) => {
        e.stale = true;
        for (const f of e.fights) if (["next", "live"].includes(f.signal)) f.signal = "unknown";
      });
      if (modal.open && currentDialog) showCard(currentDialog, true);
    }
    render();
  } finally {
    $("#refresh").disabled = false;
    loading = false;
    scheduleRefresh();
  }
}

translate();
const clock = alarm({
  $,
  t,
  save,
  read,
  findEvent,
  signal,
  label,
  time,
  toast,
  onChange() {
    if (!clock.armed) render();
    scheduleRefresh();
  },
});
load();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
  else scheduleRefresh();
});
navigator.serviceWorker?.addEventListener?.("message", (event) => {
  const id = event.data?.fight;
  if (!id) return;
  if (!clock.armed) {
    if (findEvent(id)) showCard(id);
    else params.set("fight", id);
  }
  load(true);
});
window.addEventListener("online", () => load(true));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) load(true);
});
