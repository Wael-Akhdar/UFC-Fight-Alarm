import { parseEvent, prepare } from "./logic.js";

const DAY = 86400000;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
const results =
  "https://www.mmafighting.com/boxing/527791/paul-vs-doumbe-results-live-updates-of-the-undercard-and-main-event-boxing";
const dubai = {
  id: "mvp-dubai-2026",
  name: "MVP · Christmas Eve",
  league: "MVP",
  sport: "boxing",
  city: "Dubai",
  venue: "Coca-Cola Arena",
  date: "2026-12-24T19:00:00Z",
  source: results,
  artwork: "/assets/paul-doumbe.webp",
  broadcast: "DAZN PPV",
  // Ordre publié par MMA Fighting. Les horaires intermédiaires sont indicatifs.
  // Entrées de Paul et Doumbè vers 23 h à Paris selon RMC Sport.
  bouts: [
    ["harvey-morgan", "Jahmal Harvey", "Craig Morgan", "19:00"],
    ["thibeault-watpool", "Tamm Thibeault", "Melinda Watpool", "19:45"],
    ["overeem-zimmerman", "Alistair Overeem", "Errol Zimmerman", "20:30"],
    ["cameron-mayer", "Chantelle Cameron", "Mikaela Mayer", "21:15"],
    ["paul-doumbe", "Jake Paul", "Cédric Doumbè", "22:00", "Cruiserweight · 8 rounds"],
  ],
};

const cards = [
  dubai,
  {
    id: "glory-rivals-7",
    name: "GLORY Rivals 7",
    sport: "kickboxing",
    league: "GLORY",
    city: "Almere",
    venue: "Topsportcentrum",
    date: "2027-01-16T20:30:00Z",
    source: "https://enfusionlive.com/events/enfusion-169-glory-rivals-7-almere/",
    photos: [
      "https://glory.pinkyellow.network/cache/containers/files/smaili-avatar.png/d775490175d23e4447234df55ee9430b.webp",
      "https://glory.pinkyellow.network/cache/containers/files/afakiravatar-1793784149.png/3574e509d9dc40bd24871b5f7deef810/afakiravatar-1793784149.webp",
    ],
    bouts: [
      ["chaquibi-brunswijk", "Chahid Chaquibi", "Valentino Brunswijk", "20:30"],
      ["smaili-afakir", "Younes Smaili", "Anouar Afakir", "21:00"],
    ],
  },
  {
    id: "one-inner-44",
    name: "The Inner Circle 44",
    sport: "muaythai",
    league: "ONE",
    city: "Bangkok",
    venue: "Lumpinee Stadium",
    date: "2027-01-22T11:30:00Z",
    source: "https://www.onefc.com/events/the-inner-circle-44/",
    artwork:
      "https://www.onefc.com/wp-content/uploads/2026/11/270122-BKK-OFF184_TIC44-1800x1200px-1200x800.jpg",
    // The promotion only announces the time of the show at this point.
    cardTimeOnly: true,
    bouts: [
      ["ghazali-jaosuayai", "Johan Ghazali", "Jaosuayai Mor Krungthepthonburi", "11:30", "Flyweight"],
      ["yod-iq-dayakaev", "Yod-IQ Or Pimolsri", "Abdulla Dayakaev", "11:30", "Bantamweight"],
    ],
  },
  {
    id: "golden-boy-anaheim-2027",
    name: "Golden Boy · Anaheim",
    sport: "boxing",
    league: "Golden Boy",
    city: "Anaheim",
    venue: "Honda Center",
    date: "2027-01-24T01:00:00Z",
    broadcast: "DAZN",
    source: "https://www.goldenboy.com/the-event/jan-23-barboza-vs-duarte/",
    artwork: "https://boxingschedule.co/wp-content/uploads/2026/11/unnamed-3.jpg",
    bouts: [["barboza-duarte", "Arnold Barboza Jr.", "Oscar Duarte", "04:00", "Welterweight · 12 rounds"]],
  },
];

// Seules les lignes de résultats explicites de la carte principale font foi.
// Une mention dans un paragraphe, un pronostic ou une ligne « vs » ne suffit pas.
export function boxingResults(html) {
  const body = html.match(/"articleBody"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1];
  if (!body) return null;
  let lines;
  try {
    lines = JSON.parse(body).split("Main Card (")[1]?.split("Prelims (")[0];
  } catch {
    return null;
  }
  if (!lines || !lines.includes("Jake Paul") || !lines.includes("Mikaela Mayer")) return null;
  return lines.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split("\n");
}

export function editorial(now, lines = null) {
  return cards
    .filter((c) => {
      const start = Date.parse(c.date);
      return start > now - 9 * 3600000 && start <= now + 45 * DAY;
    })
    .map(({ bouts, photos, ...card }) => {
      const tracking = card.id === dubai.id ? "results" : "clock";
      const fights = bouts.map(([id, a, b, at, weight = ""], i) => {
        const names = [a, b];
        const surnames = names.map((n) =>
          n.split(" ").at(-1).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase(),
        );
        const result =
          tracking === "results" &&
          lines?.find(
            (line) =>
              surnames.every((n) => line.includes(n)) && / def\. | fought to a .*draw|no contest/.test(line),
          );
        return {
          id,
          names,
          weight,
          records: [],
          state: result ? "post" : "pre",
          date: card.date,
          cardTimeOnly: card.cardTimeOnly,
          scheduled: card.date.slice(0, 11) + at + ":00Z",
          photos: i === bouts.length - 1 ? photos : undefined,
        };
      });
      return prepare({ ...card, fights, tracking, stale: tracking === "results" && !lines }, now);
    });
}

const leagues = ["ufc", "pfl"];
// Au plus quatre instantanés par instance (deux ligues, deux horizons).
// Aucune promesse de requête réseau n'est partagée entre invocations du Worker.
const snapshots = new Map();

async function scoreboard(league, dates, fresh) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), fresh ? 2000 : 2500);
  let delay;
  async function read(host) {
    const url = `https://${host}/apis/site/v2/sports/mma/${league}/scoreboard?dates=${dates}`;
    const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error(`ESPN ${response.status}`);
    const { events } = await response.json();
    if (!Array.isArray(events)) throw new Error("Calendrier ESPN absent");
    const cards = events.filter((e) => e?.id != null && e.id !== "" && Array.isArray(e.competitions));
    if (events.length && !cards.length) throw new Error("Calendrier ESPN illisible");
    return cards.map((e) => parseEvent(e, league)).filter((e) => e.fights.length && e.date);
  }
  try {
    const primary = read("site.api.espn.com");
    // Pas de seconde requête quand le premier hôte répond rapidement.
    const result = await Promise.race([
      primary.catch(() => null),
      new Promise((resolve) => {
        delay = setTimeout(resolve, fresh ? 350 : 600);
      }),
    ]);
    return result || (await Promise.any([primary, read("site.web.api.espn.com")]));
  } finally {
    clearTimeout(delay);
    clearTimeout(deadline);
    controller.abort();
  }
}

async function espn(league, now, fresh, liveWindow) {
  const dates = `${ymd(now - DAY)}-${ymd(now + (liveWindow ? 1 : 45) * DAY)}`;
  const key = league + (liveWindow ? "-live" : "");
  const saved = snapshots.get(key);
  const age = saved?.dates === dates && saved.at <= now ? now - saved.at : Infinity;
  let events;
  let stale = false;
  if (!fresh && saved && age < saved.ttl) {
    events = saved.events;
  } else {
    try {
      events = await scoreboard(league, dates, fresh);
      const margin = (league === "pfl" ? 5 : 1.5) * 3600000;
      const live = events.some((e) => {
        const elapsed = now - Date.parse(e.date);
        return (elapsed >= -margin && elapsed <= 12 * 3600000) || e.fights.some((f) => f.state === "in");
      });
      if (!snapshots.has(key) || snapshots.get(key).at <= now) {
        snapshots.set(key, { at: now, dates, events, ttl: live ? 4000 : 60000 });
      }
    } catch {
      if (fresh || age >= 15 * 60000) return { events: [], missing: true };
      events = saved.events;
      stale = true;
    }
  }
  // Les estimations et signaux dépendent de l'heure et ne doivent jamais
  // modifier l'instantané du cache, y compris en cas de repli hors ligne.
  return {
    events: structuredClone(events).map((event) => {
      if (stale) event.stale = true;
      return prepare(event, now);
    }),
    missing: stale,
  };
}

// Sans filtre, le calendrier rassemble toutes les sources. Le suivi en direct
// demande une source fraîche et, sur ESPN, uniquement les trois jours utiles.
export async function calendar(now = Date.now(), { fresh = false, league, liveWindow = false } = {}) {
  const includeEditorial = league == null || league === "editorial";
  if (!includeEditorial && !leagues.includes(league)) throw new RangeError("Ligue inconnue");
  const selected = leagues.filter((name) => league == null || league === name);
  const duringCard =
    includeEditorial &&
    now >= Date.parse(dubai.date) - 3 * 3600000 &&
    now < Date.parse(dubai.date) + 9 * 3600000;
  const [feeds, lines] = await Promise.all([
    Promise.all(selected.map((name) => espn(name, now, fresh, liveWindow))),
    duringCard
      ? fetch(results, { signal: AbortSignal.timeout(2500), cache: "no-store" })
          .then(async (r) => (r.ok ? boxingResults(await r.text()) : null))
          .catch(() => null)
      : null,
  ]);
  const events = feeds.flatMap((feed) => feed.events);
  if (includeEditorial) events.push(...editorial(now, lines));
  const missing = selected.filter((_, index) => feeds[index].missing);
  return { now, missing, events: events.sort((a, b) => Date.parse(a.date) - Date.parse(b.date)) };
}
