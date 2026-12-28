// Logique pure (aucun accès réseau) : parsing ESPN, estimation d'horaires,
// et décision des notifications à envoyer. Testable avec `node --test`.

export const TOPIC_PREFIX = "ufc-reveil-";
export const topicFor = (fightId) => TOPIC_PREFIX + fightId;

const FIGHT_MIN = 22 * 60 * 1000; // durée moyenne "combat + entre-deux" sur une carte UFC
const NAG_MAX = 3; // nb total de notifs urgentes envoyées pour le réveil

const cancelledStatus = (name, detail) =>
  /CANCEL|POSTPON|NO_CONTEST_PRE|WITHDRAWN|REMOVED/i.test(name) ||
  /cancel|postpon|withdrawn|removed/i.test(detail);
const paused = (name) => /DELAYED|SUSPENDED|INTERRUPTED/i.test(name);
const validTime = (value) => Number.isFinite(Date.parse(value));

// Le flux UFC peut publier l'entrée des combattants avant le premier round.
// « Fight Open » seul correspond à l'ouverture du suivi par le diffuseur.
function mmaState(type, details, eventStatus) {
  if (type.completed || type.state === "post" || eventStatus?.completed || eventStatus?.state === "post")
    return "post";
  if (Array.isArray(details)) {
    if (details.some((d) => d?.type?.text === "Fight Over")) return "post";
    if (details.some((d) => /^(Walkout|Tale of the tape|Staredown|Round Start)$/i.test(d?.type?.text)))
      return "in";
  }
  return type.state || "pre";
}

const artwork = new Map([
  ["600062421", ["dallas", "Yair Rodriguez", "Steve Garcia"]],
  ["600062900", ["vegas", "Sean Brady", "Gabriel Bonfim"]],
  ["600062191", ["toronto", "Joshua Van", "Manel Kape"]],
  ["600062420", ["sydney", "Quillan Salkilld", "Benoît Saint Denis"]],
]);

export function parseEvent(e, league = "ufc") {
  const prefix = league === "pfl" ? "pfl-" : "";
  const eventStatus = e.status?.type;
  const off = cancelledStatus(eventStatus?.name, eventStatus?.detail);
  const competitions = Array.isArray(e.competitions) ? e.competitions : [];
  const seen = new Set();
  const fights = [];
  let hasSegments = true;
  for (const c of competitions) {
    if (c?.id == null || c.id === "" || seen.has(String(c.id))) continue;
    seen.add(String(c.id));
    const st = c.status || {};
    const t = off ? eventStatus : st.type || {};
    const plays = Array.isArray(c.details) ? c.details.map((d) => d?.type?.text) : [];
    const state = mmaState(t, c.details, eventStatus);
    const segmentStart = [c.date, c.startDate].find(validTime);
    if (!segmentStart) hasSegments = false;
    const comps = (Array.isArray(c.competitors) ? c.competitors.filter(Boolean) : []).sort(
      (a, b) => (a.order || 0) - (b.order || 0),
    );
    fights.push({
      id: prefix + c.id,
      photos: comps.map((x) =>
        /^\d+$/.test(x.id) ? `https://a.espncdn.com/i/headshots/mma/players/full/${x.id}.png` : "",
      ),
      date: segmentStart || (validTime(e.date) ? e.date : ""),
      weight: c.type?.abbreviation || "",
      names: comps.map((x) => x.athlete?.displayName || x.athlete?.fullName || "?"),
      records: comps.map((x) => x.records?.[0]?.summary || ""),
      winner: comps.findIndex((x) => x.winner),
      state,
      // On a detailed UFC broadcast, the previous bout can finish 20+ minutes
      // before the next walkout. Results-only feeds still use the previous result.
      timeline:
        league === "ufc" &&
        plays.some((p) => /^(Walkout|Round Start|Round End|Fight Over|Staredown|Tale of the tape)$/i.test(p)),
      entering:
        state === "in" &&
        plays.some((p) => /^(Walkout|Staredown|Tale of the tape)$/i.test(p)) &&
        !plays.some((p) => /^Round (Start|End)$/i.test(p)),
      status:
        paused(eventStatus?.name) && !cancelledStatus(t.name, t.detail) ? eventStatus.name : t.name || "",
      detail: t.detail || "",
      round: st.period || 0,
      clock: st.displayClock || "",
      topic: topicFor(prefix + c.id),
    });
  }
  // Chez ESPN, date est le début du segment. À heure égale, conserver
  // impérativement l'ordre du flux, pas les identifiants ou l'ordre des noms.
  if (hasSegments) {
    fights.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const starts = [...new Set(fights.map((f) => Date.parse(f.date)))].reverse();
    // Correspondance avec les cardSegment ESPN Core (main, prelims1, prelims2).
    // Éviter un second appel par carte et ignorer les formats non reconnus.
    const segments = ["main", "prelims", "early"];
    if (starts.length <= segments.length) {
      for (const f of fights) f.cardSegment = segments[starts.indexOf(Date.parse(f.date))];
    }
  }
  const venue = competitions.find((c) => c?.venue)?.venue;
  const headliner = fights.at(-1);
  const poster = artwork.get(String(e.id));
  const matched =
    league === "ufc" &&
    poster &&
    headliner &&
    !isCancelled(headliner) &&
    poster.slice(1).every((name) => headliner.names.includes(name));
  return {
    id: prefix + e.id,
    name: e.name || league.toUpperCase(),
    date: validTime(e.date) ? e.date : fights[0]?.date,
    fights,
    sport: "mma",
    league: league.toUpperCase(),
    tracking: "results",
    artwork: matched ? `/assets/${poster[0]}.webp` : undefined,
    city: venue?.address?.city || "",
    venue: venue?.fullName || "",
    source: `https://www.espn.com/mma/fightcenter/_/id/${e.id}/league/${league}`,
  };
}

export const label = (f) => f.names.join(" vs ");
export const isCancelled = (f) => cancelledStatus(f.status, f.detail);

/** Estimations d'affichage uniquement. Une pause entre segments ne raccourcit pas la carte. */
export function withEstimates(event, now = Date.now()) {
  let cursor = null;
  let started = null;
  for (const fight of event.fights) {
    fight.est = null;
    if (isCancelled(fight)) continue;
    if (fight.state !== "pre") {
      cursor = now + FIGHT_MIN * (fight.state === "in" ? 0.5 : 0.3);
      started = Date.parse(fight.date);
      continue;
    }
    if (validTime(fight.scheduled)) {
      fight.est = Date.parse(fight.scheduled);
    } else if (validTime(fight.date) || cursor !== null) {
      const start = validTime(fight.date) ? Date.parse(fight.date) : cursor;
      // Certains segments PFL démarrent bien avant l'heure annoncée.
      fight.est = started === start ? cursor : Math.max(start, cursor ?? start);
    }
    if (fight.est != null) cursor = fight.est + FIGHT_MIN;
  }
  return event;
}

const note = (f, title, message, priority, tags) => ({ topic: f.topic, title, message, priority, tags });
// Les topics sont partagés entre tous les abonnés (fuseaux différents) :
// dans les notifs on donne une durée relative, jamais une heure.
const inMin = (ms, now) => {
  const m = Math.max(0, Math.round((ms - now) / 60000));
  if (m < 60) return `~${m} min`;
  const h = Math.floor(m / 60),
    r = Math.round((m % 60) / 5) * 5;
  return `~${h}h${r ? String(r).padStart(2, "0") : ""}`;
};
// Priorités ntfy : 2 = silencieux (pas de son ni vibration), 3 = normal, 5 = urgent (réveil)
const SILENT = 2;

/**
 * Calcule les notifications à envoyer pour un événement.
 * Approche "par niveau" (on regarde l'état actuel, pas les transitions) + mémoire
 * de ce qui a déjà été envoyé => robuste aux crons ratés et à un déploiement en cours de soirée.
 *
 * state = { sent: {clé:1}, nag: {topic: {n, title, message}}, known: {fightId: label} }
 */
export function step(prevState, event, now = Date.now()) {
  const state = structuredClone(prevState || { sent: {}, nag: {}, known: {} });
  const notes = [];
  const send = (key, n) => {
    if (state.sent[key]) return false;
    state.sent[key] = 1;
    notes.push(n);
    return true;
  };

  // 1) relances du réveil (2e, 3e notif urgente, une par minute)
  for (const [topic, g] of Object.entries(state.nag)) {
    if (g.n >= NAG_MAX) continue;
    g.n++;
    notes.push({
      topic,
      title: g.title,
      message: `${g.message} (${g.n}/${NAG_MAX})`,
      priority: 5,
      tags: ["rotating_light", "boxing_glove"],
    });
  }

  withEstimates(event, now);
  const ids = new Set(event.fights.map((f) => f.id));

  // 2) combats retirés de la carte
  for (const [id, lbl] of Object.entries(state.known)) {
    if (!ids.has(id)) {
      send(`gone:${id}`, {
        topic: topicFor(id),
        title: "Combat retiré de la carte",
        message: `${lbl} n'apparaît plus sur la carte ESPN.`,
        priority: SILENT,
        tags: ["warning"],
      });
      delete state.known[id];
    }
  }
  for (const f of event.fights) state.known[f.id] = label(f);

  // 3) combats annulés
  for (const f of event.fights)
    if (isCancelled(f))
      send(
        `cancel:${f.id}`,
        note(f, "Combat annulé", `${label(f)} : ${f.detail || "annulé"}`, SILENT, ["warning"]),
      );

  const active = event.fights.filter((f) => !isCancelled(f));
  const evStarted = active.some((f) => f.state !== "pre");

  // 4) "la soirée a commencé" → confirmation pour tous les abonnés
  if (evStarted && !state.sent.started) {
    state.sent.started = 1;
    for (const f of active)
      if (f.state === "pre")
        notes.push(
          note(
            f,
            "La soirée UFC a commencé ✅",
            `Je surveille pour toi : ${label(f)}. Début estimé dans ${inMin(f.est, now)}. Dors tranquille.`,
            SILENT,
            ["white_check_mark"],
          ),
        );
  }

  active.forEach((f, i) => {
    const prev = active[i - 1];
    const prev2 = active[i - 2];
    const lbl = label(f);

    if (f.state === "in") {
      // le combat a démarré
      const woke = state.sent[`go:${f.id}`];
      send(
        `live:${f.id}`,
        note(f, "🥊 C'EST PARTI !", `${lbl} a commencé !`, woke ? 3 : 5, ["boxing_glove"]),
      );
      state.sent[`go:${f.id}`] = 1;
      delete state.nag[f.topic];
      return;
    }
    if (f.state !== "pre") return;

    // le combat d'avant est terminé (ou c'est le 1er combat et la soirée démarre) → RÉVEIL
    if (prev && prev.state === "post") {
      const title = "🚨 RÉVEILLE-TOI ! Ton combat arrive";
      const message = `${label(prev)} est terminé. Prochain : ${lbl} (walkouts dans ~10 min)`;
      if (send(`go:${f.id}`, note(f, title, message, 5, ["rotating_light", "boxing_glove"])))
        state.nag[f.topic] = { n: 1, title, message };
      return;
    }

    // pré-alerte : plus qu'un combat avant le tien
    if (prev2 && prev2.state === "post" && prev && prev.state === "in")
      send(
        `soon:${f.id}`,
        note(
          f,
          "⏰ Plus qu'un combat avant le tien",
          `${label(prev)} est en cours. Ensuite : ${lbl}. Le réveil sonnera à la fin de ce combat.`,
          SILENT,
          ["alarm_clock"],
        ),
      );
  });

  // ménage des relances terminées
  for (const [t, g] of Object.entries(state.nag)) if (g.n >= NAG_MAX) delete state.nag[t];

  return { state, notes };
}

function sameSegment(previous, current) {
  if (previous.cardSegment && current.cardSegment) return previous.cardSegment === current.cardSegment;
  return previous.date === current.date || Date.parse(previous.date) === Date.parse(current.date);
}

// Le signal reste calculable depuis un instantané sans mémoriser les transitions.
export function signal(event, fight, now = Date.now()) {
  if (!event || !fight) return "unknown";
  const index = event.fights.findIndex((f) => f.id === fight.id);
  if (index < 0) return "unknown";
  const current = event.fights[index];
  if (isCancelled(current)) return "cancel";
  if (current.state === "post") return "over";
  if (event.stale || paused(current.status)) return "wait";
  if (current.state === "in") {
    // Une mise à jour tardive peut encore laisser le combat précédent en direct.
    if (
      event.fights.slice(index + 1).some((f) => !isCancelled(f) && (f.state === "in" || f.state === "post"))
    )
      return "wait";
    return "live";
  }
  if (event.tracking === "results") {
    let previous;
    for (let i = 0; i < event.fights.length; i++) {
      const other = event.fights[i];
      if (isCancelled(other)) continue;
      // Un état partiel de carte ne doit pas déclencher plusieurs réveils.
      if (other.state === "in" || (i > index && other.state === "post")) return "wait";
      if (event.sport === "mma" && i < index && other.state !== "post") return "wait";
      if (i < index) previous = other;
    }
    if (!previous && event.sport !== "mma") return "unknown";
    if (previous?.state !== "post") return "wait";
    // Le premier combat d'un nouveau segment ESPN attend son vrai passage
    // en direct. La fin des prélims peut précéder une longue interruption.
    if (event.sport === "mma" && (!sameSegment(previous, current) || previous.timeline)) return "wait";
    return "next";
  }
  if (!current.est) return "unknown";
  if (now > current.est + 30 * 60000) return "over";
  return now >= current.est - 10 * 60000 ? "time" : "wait";
}

export function prepare(event, now) {
  withEstimates(event, now);
  for (const fight of event.fights) fight.signal = signal(event, fight, now);
  return event;
}
