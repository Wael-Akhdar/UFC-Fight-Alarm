const closed = (fight) => fight.signal === "over" || fight.signal === "cancel";
export const headline = (event) => event.fights.findLast((fight) => !closed(fight));
export const canArm = (event, fight) =>
  event.tracking === "results" && !event.stale && fight.signal === "wait";
export const underway = (event) =>
  event.tracking === "results" &&
  !event.stale &&
  event.fights.some((f) => f.signal === "live" || f.signal === "next");

// Keep the grid chronological. Lead the carousel with a live card, then a trackable one.
export function highlights(events) {
  const rank = (event) => (underway(event) ? 0 : canArm(event, headline(event)) ? 1 : 2);
  return events.filter(headline).sort((a, b) => rank(a) - rank(b));
}

const fold = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\bjack\b/g, "jake")
    .replace(/\bdombe\b/g, "doumbe")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function search(events, featured, sport, query) {
  const text = fold(query);
  const tokens = text.split(" ");
  const matches = (s) => {
    const normalized = fold(s);
    return tokens.every((token) => normalized.includes(token));
  };
  const results = [];
  for (const event of events) {
    if (sport !== "all" && event.sport !== sport) continue;
    const main = headline(event);
    if (!main || (!text && sport === "all" && event === featured)) continue;
    const name = [event.city, event.league, event.sport, event.venue].join(" ");
    if (!text || matches(name)) results.push({ event, fight: main });
    else {
      const fights = event.fights.filter((f) => !closed(f) && matches(name + " " + f.names.join(" ")));
      if (fights.length) {
        for (const fight of fights.reverse()) results.push({ event, fight });
      } else if (matches(event.name)) results.push({ event, fight: main });
    }
  }
  return results;
}

export function replaceLeague(data, league, events) {
  const otherLeagues = data.events.filter((e) => e.league.toLowerCase() !== league);
  return { ...data, events: [...otherLeagues, ...events], missing: data.missing.filter((l) => l !== league) };
}

// Respect the API's remaining cache lifetime. The server shortens it around a live card.
export function pollDelay(headers, data) {
  const age = headers.get("cache-control")?.match(/\bmax-age=(\d+)/i);
  if (age) return Math.min(60, Math.max(1, Number(age[1]))) * 1000;
  return data.missing.length || data.events.some(underway) ? 4000 : 60_000;
}
