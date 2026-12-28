import { test } from "node:test";
import assert from "node:assert/strict";
import { calendar } from "../src/calendar.js";
import { parseEvent, prepare, signal } from "../src/logic.js";

const date = "2027-01-16T22:00Z";
const main = "2027-01-17T01:00Z";
const now = Date.parse(date);
const bout = (id, state = "pre", start = date, name = "") => ({
  id,
  date: start,
  status: { type: { state, name } },
  competitors: [
    { order: 2, id: 2, athlete: { displayName: "Steve Garcia" } },
    { order: 1, id: 1, athlete: { displayName: "Yair Rodriguez" } },
  ],
});
const card = (...competitions) => ({ id: "600062421", date, competitions });
const feed = (...competitions) => Response.json({ events: [card(...competitions)] });

test("les segments ESPN sont chronologiques et l’ordre interne est conservé", () => {
  const raw = card(bout(3, "pre", main), bout(9), bout(8), bout(8), null, bout(1, "pre", main));
  const event = prepare(parseEvent(raw), now);
  assert.deepEqual(
    event.fights.map((f) => f.id),
    ["9", "8", "3", "1"],
  );
  assert.deepEqual(
    event.fights.map((f) => f.cardSegment),
    ["prelims", "prelims", "main", "main"],
  );
  assert.deepEqual(
    event.fights.map((f) => f.est),
    [now, now + 22 * 60000, Date.parse(main), Date.parse(main) + 22 * 60000],
  );
  assert.deepEqual(event.fights[0].names, ["Yair Rodriguez", "Steve Garcia"]);
  assert.deepEqual(
    event.fights.map((f) => f.signal),
    ["wait", "wait", "wait", "wait"],
  );
  assert.equal(event.artwork, "/assets/dallas.webp");
  raw.competitions.at(-1).competitors[0].athlete.displayName = "Remplaçant";
  assert.equal(parseEvent(raw).artwork, undefined);
  assert.equal(parseEvent(raw, "pfl").fights[0].id, "pfl-9");
});

test("les formats ESPN inconnus ne reçoivent pas de nom de segment", () => {
  const segments = (...items) => parseEvent(card(...items)).fights.map((f) => f.cardSegment);
  const early = bout(1, "pre", "2027-01-16T20:00Z");
  assert.deepEqual(segments(bout(1)), ["main"]);
  assert.deepEqual(segments(early, bout(2), bout(3, "pre", main)), ["early", "prelims", "main"]);
  assert.ok(
    segments(early, bout(2), bout(3, "pre", main), bout(4, "pre", "2027-01-17T03:00Z")).every((x) => !x),
  );
  assert.ok(segments(early, bout(2, "pre", null)).every((x) => !x));
});

test("les actions UFC permettent de repérer les entrées et la fin avant le changement de statut", () => {
  const current = bout(1, "pre", date, "STATUS_SCHEDULED");
  const next = bout(2);
  const actions = (...texts) => {
    current.details = texts.map((text) => ({ type: { text } }));
    return prepare(parseEvent(card(current, next)), now).fights.map((f) => f.signal);
  };
  assert.deepEqual(actions("Fight Open"), ["wait", "wait"]);
  assert.deepEqual(actions("Walkout", "Fight Open"), ["live", "wait"]);
  assert.deepEqual(actions("Round Start", "Staredown"), ["live", "wait"]);
  current.status.type.state = "in";
  assert.deepEqual(actions("Round End", "Round Start"), ["live", "wait"]);
  assert.deepEqual(actions("Fight Over", "Round End", "Round Start"), ["over", "wait"]);
  current.status.type.name = "STATUS_WITHDRAWN";
  assert.deepEqual(actions("Walkout"), ["cancel", "wait"]);
});

test("pendant la pause entre segments, le premier combat attend le direct même si l’heure est passée", () => {
  const event = prepare(parseEvent(card(bout(1, "post"), bout(2, "pre", main), bout(3, "pre", main))), now);
  const [, first, second] = event.fights;
  assert.equal(first.est, Date.parse(main));
  assert.equal(signal(event, first, first.est + 3600000), "wait");
  first.state = "in";
  assert.equal(signal(event, first), "live");
  assert.equal(signal(event, second), "wait");
  first.state = "post";
  assert.equal(signal(event, second), "next");
});

test("un segment PFL qui démarre en avance recale uniquement les estimations concernées", () => {
  const start = now - 3 * 3600000;
  const raw = card(bout(1, "in"), bout(2), bout(3), bout(4, "pre", main));
  const event = prepare(parseEvent(raw, "pfl"), start);
  assert.deepEqual(
    event.fights.map((f) => f.est),
    [null, start + 11 * 60000, start + 33 * 60000, Date.parse(main)],
  );
  assert.deepEqual(
    event.fights.map((f) => f.signal),
    ["live", "wait", "wait", "wait"],
  );
});

test("un retrait est ignoré dans le calcul du prochain combat et du temps restant", () => {
  const raw = card(bout(1, "post"), bout(2, "pre", date, "STATUS_POSTPONED"), bout(3), bout(4));
  const event = prepare(parseEvent(raw), now);
  assert.deepEqual(
    event.fights.map((f) => f.signal),
    ["over", "cancel", "next", "wait"],
  );
  assert.equal(event.fights[1].est, null);
  assert.equal(event.fights[3].est - event.fights[2].est, 22 * 60000);
  const removed = event.fights.splice(1, 1)[0];
  assert.equal(signal(event, removed), "unknown");
  assert.equal(signal(event, event.fights[1]), "next");
  raw.status = { type: { name: "STATUS_CANCELED" } };
  assert.ok(prepare(parseEvent(raw), now).fights.every((f) => f.signal === "cancel"));
});

test("une carte partielle ou interrompue ne provoque pas de second réveil", () => {
  const event = prepare(parseEvent(card(bout(1, "post"), bout(2), bout(3, "in"), bout(4))), now);
  assert.deepEqual(
    event.fights.map((f) => f.signal),
    ["over", "wait", "live", "wait"],
  );
  event.fights[2].state = "post";
  assert.equal(signal(event, event.fights[1]), "wait");
  assert.equal(signal(event, event.fights[3]), "wait");
  event.fights[1].state = "post";
  assert.equal(signal(event, event.fights[3]), "next");
  event.fights[3].status = "STATUS_DELAYED";
  assert.equal(signal(event, event.fights[3]), "wait");
  const raw = card(bout(1, "in"), bout(2, "in"));
  assert.deepEqual(
    prepare(parseEvent(raw), now).fights.map((f) => f.signal),
    ["wait", "live"],
  );
  raw.status = { type: { name: "STATUS_SUSPENDED" } };
  assert.deepEqual(
    prepare(parseEvent(raw), now).fights.map((f) => f.signal),
    ["wait", "wait"],
  );
});

test("la boucle live interroge seulement la ligue demandée, sans cache, sur trois jours UTC", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => feed(bout(1)));
  const options = { fresh: true, league: "pfl", liveWindow: true };
  const dubaiTime = Date.parse("2026-12-24T20:00Z");
  for (let i = 0; i < 2; i++) {
    const data = await calendar(dubaiTime, options);
    assert.deepEqual(
      data.events.map((e) => e.id),
      ["pfl-600062421"],
    );
    assert.deepEqual(data.missing, []);
  }
  assert.equal(mock.mock.callCount(), 2);
  for (const {
    arguments: [url, init],
  } of mock.mock.calls) {
    assert.ok(url.endsWith("/mma/pfl/scoreboard?dates=20261223-20261225"));
    assert.equal(init.cache, "no-store");
  }
  await assert.rejects(calendar(now, { league: "boxing" }), RangeError);
});

test("chaque ligue a son cache de 60 secondes, indépendant de la fenêtre live", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => feed(bout(9)));
  const start = Date.parse("2027-01-05T14:00Z");
  const first = await calendar(start);
  first.events.find((e) => e.league === "UFC").fights[0].names[0] = "modifié";
  const hit = await calendar(start + 59999, { league: "ufc" });
  assert.equal(hit.events[0].fights[0].names[0], "Yair Rodriguez");
  assert.equal(mock.mock.callCount(), 2);
  await calendar(start + 59999, { league: "ufc", liveWindow: true });
  assert.equal(mock.mock.callCount(), 3);
  await calendar(start + 60000, { league: "ufc" });
  assert.equal(mock.mock.callCount(), 4);
});

test("le suivi de boxe est indépendant des flux ESPN", async (t) => {
  const fetcher = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      articleBody: "Main Card (DAZN)\nJake Paul vs. Cédric Doumbè\nMikaela Mayer def. Chantelle Cameron",
    }),
  );
  const options = { league: "editorial", fresh: true };
  const live = await calendar(Date.parse("2026-12-24T20:00Z"), options);
  assert.equal(live.events[0].fights.at(-1).signal, "next");
  await calendar(now, options);
  assert.equal(fetcher.mock.callCount(), 1);
  assert.ok(fetcher.mock.calls[0].arguments[0].startsWith("https://www.mmafighting.com/"));
});

test("avec un début anticipé, le cache se limite déjà à 4 secondes", async (t) => {
  for (const [league, lead] of [
    ["pfl", 5],
    ["ufc", 1.5],
  ]) {
    const start = now - lead * 3600000;
    const fetcher = t.mock.method(globalThis, "fetch", async () => feed(bout(1)));
    await calendar(start, { league });
    await calendar(start + 3999, { league });
    assert.equal(fetcher.mock.callCount(), 1);
    await calendar(start + 4000, { league });
    assert.equal(fetcher.mock.callCount(), 2);
    fetcher.mock.restore();
  }
});

test("en direct, un échec après 4 s permet seulement l’affichage temporaire de la carte", async (t) => {
  let offline = false;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    if (offline) throw new Error("offline");
    return feed(bout(1, "post"), bout(2));
  });
  const options = { league: "ufc" };
  const first = await calendar(now, options);
  assert.equal(first.events[0].fights[1].signal, "next");
  offline = true;
  const cached = await calendar(now + 3999, options);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(cached.events[0].fights[1].est - first.events[0].fights[1].est, 3999);
  const fallback = await calendar(now + 4000, options);
  assert.equal(mock.mock.callCount(), 3);
  assert.deepEqual(fallback.missing, ["ufc"]);
  assert.equal(fallback.events[0].stale, true);
  assert.equal(fallback.events[0].fights[1].signal, "wait");
  assert.equal(first.events[0].fights[1].signal, "next");
  const fresh = await calendar(now + 4010, { ...options, fresh: true });
  assert.deepEqual(fresh.missing, ["ufc"]);
  assert.deepEqual(fresh.events, []);
  assert.deepEqual((await calendar(now + 15 * 60000, options)).events, []);
});

test("une réponse invalide bascule sur le second serveur et une panne isolée laisse les autres cartes", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("/pfl/")) return new Response(null, { status: 502 });
    if (url.includes("site.api.")) return Response.json({ error: true });
    return feed(bout(3, "in"));
  });
  const response = await calendar(now, { fresh: true });
  assert.deepEqual(response.missing, ["pfl"]);
  assert.equal(response.events.find((e) => e.league === "UFC").fights[0].signal, "live");
  assert.ok(response.events.some((e) => e.league === "GLORY"));
});

test("la réponse de secours interrompt le premier serveur en cas de lenteur", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    requests.push(signal);
    if (url.includes("site.api.")) {
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    }
    return feed(bout(4, "in"));
  });
  const response = await calendar(now, { fresh: true, league: "ufc" });
  assert.equal(requests.length, 2);
  assert.ok(requests[0].aborted);
  assert.equal(response.events[0].fights[0].signal, "live");
});

test("les deux hôtes d’une ligue partagent la même limite de temps", async (t) => {
  const timers = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  const requests = t.mock.method(
    globalThis,
    "fetch",
    async (url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  );
  const pending = calendar(now, { fresh: true, league: "pfl" });
  timers.find((x) => x.ms === 350).fn();
  await new Promise(setImmediate);
  assert.equal(requests.mock.callCount(), 2);
  timers.find((x) => x.ms === 2000).fn();
  assert.deepEqual(await pending, { now, events: [], missing: ["pfl"] });
});

test("UFC détaillé : attendre une vraie entrée, même après un KO rapide", () => {
  const action = (text) => ({ type: { text } });
  const first = { ...bout(1, "post"), details: [action("Fight Over"), action("Round Start")] };
  const second = bout(2);
  const check = () => prepare(parseEvent(card(first, second)), now).fights[1];
  assert.equal(check().signal, "wait");
  second.details = [action("Fight Open")];
  assert.equal(check().signal, "wait");
  second.details.unshift(action("Walkout"));
  assert.equal(check().signal, "live");
  assert.equal(check().entering, true);
  second.details.unshift(action("Round Start"));
  assert.equal(check().entering, false);
  assert.equal(check().signal, "live");
  second.details.unshift(action("Fight Over"));
  assert.equal(check().signal, "over");
});

test("les sources sans entrées continuent de réveiller à la fin du combat précédent", () => {
  for (const league of ["pfl", "ufc"]) {
    const first = bout(1, "post");
    if (league === "pfl") first.details = [{ type: { text: "Fight Over" } }];
    const event = prepare(parseEvent(card(first, bout(2)), league), now);
    assert.equal(event.fights[1].signal, "next");
  }
});

test("chaque affiche est retirée quand les combattants ne correspondent plus", () => {
  for (const [id, pair, city] of [
    ["600062900", ["Sean Brady", "Gabriel Bonfim"], "vegas"],
    ["600062191", ["Joshua Van", "Manel Kape"], "toronto"],
    ["600062420", ["Quillan Salkilld", "Benoît Saint Denis"], "sydney"],
  ]) {
    const raw = { ...card(bout(1)), id };
    const fight = raw.competitions[0];
    fight.competitors.forEach((c, i) => (c.athlete.displayName = pair[i]));
    assert.equal(parseEvent(raw).artwork, `/assets/${city}.webp`);
    fight.competitors[0].athlete.displayName = "Remplaçant";
    assert.equal(parseEvent(raw).artwork, undefined);
  }
});
