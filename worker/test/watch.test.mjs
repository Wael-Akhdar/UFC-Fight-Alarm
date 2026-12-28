import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { FightWatch, makeWatch, pollAt } from "../src/watch.js";
import { editorial } from "../src/calendar.js";
import { lifetime } from "../src/index.js";

const now = Date.parse("2026-12-24T21:00Z");
const target = { channel: "ios", token: "a".repeat(64), sandbox: false, liveOnly: true };
const watch = (fight, at = now, events = editorial(now, [])) => makeWatch({ fight, target }, events, at);
function fixture() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec: (sql, ...values) => {
        const rows = db.prepare(sql).all(...values);
        return { one: () => rows[0], toArray: () => rows };
      },
    },
    setAlarm(t) {
      this.at = t;
    },
    deleteAlarm() {
      this.at = null;
    },
  };
  const server = new FightWatch({ storage }, {});
  const request = (data, method = "POST") =>
    server.fetch(
      new Request("https://example.com", {
        method,
        body: JSON.stringify(data),
      }),
    );
  const calls = [];
  const send = async (_, target, message) => {
    calls.push(message);
    return new Response();
  };
  const count = () => db.prepare("SELECT COUNT(*) n FROM watches").get().n;
  return { db, storage, server, request, calls, send, count };
}
test("les inscriptions refusent les combats absents, terminés, périmés et sans résultat en direct", () => {
  assert.equal(watch("unknown"), null);
  assert.equal(watch("smaili-afakir", now - 7200000), null);
  assert.equal(watch("paul-doumbe", now, editorial(now)), null);
  const event = editorial(now, [])[0];
  event.fights.at(-1).state = "post";
  assert.equal(watch("paul-doumbe", now, [event]), null);
  assert.equal(makeWatch({ target: { channel: "web" }, fight: "test" }, [], now), null);
});
test("test téléphone indépendant du programme, 20 s, un seul envoi puis mise en veille", async () => {
  const { request, server, storage, send, calls, count } = fixture();
  const first = watch("test"),
    second = watch("test", now + 15000);
  const load = () => assert.fail("le test ne consulte pas ESPN");
  await request(first);
  await request(second);
  assert.equal(storage.at, now + 20000);
  await server.tick(now + 19999, load, send);
  assert.equal(calls.length, 0);
  await server.tick(now + 20000, load, send);
  await server.schedule();
  assert.equal(storage.at, now + 35000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "next");
  assert.equal(calls[0].receipt, first.id);
  await request({ id: second.id }, "DELETE");
  assert.equal(storage.at, null);
  await server.tick(now + 40000, load, send);
  assert.equal(calls.length, 1);
  assert.equal(count(), 0);
});
test("une heure après l’estimation, seul un résultat du combat précédent déclenche le réveil", async () => {
  const { request, server, storage, calls, send } = fixture();
  const events = editorial(now, []);
  const late = Date.parse("2026-12-24T23:00Z");
  const load = () => ({ events });
  const sub = watch("paul-doumbe");
  await request(sub);
  await server.tick(late, load, send);
  await server.schedule();
  assert.equal(calls.length, 0);
  events[0].fights.at(-2).state = "post";
  await server.tick(storage.at, load, send);
  await server.tick(late + 60000, load, send);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "next");
  assert.equal(calls[0].receipt, sub.id);
});
test("une panne puis un 503 sont réessayés, une annulation et un jeton expiré sont définitifs", async () => {
  const { request, server, count } = fixture();
  const events = editorial(now, []);
  const a = watch("paul-doumbe"),
    b = watch("paul-doumbe"),
    c = watch("paul-doumbe");
  for (const sub of [a, b, c]) await request(sub);
  events[0].fights.at(-2).state = "post";
  const hits = [];
  const send = async (_, __, msg) => {
    hits.push(msg.receipt);
    return new Response(null, { status: msg.receipt === a.id ? 410 : hits.length <= 2 ? 503 : 200 });
  };
  await server.tick(now, () => ({ events: [] }), send);
  assert.equal(count(), 3);
  await server.tick(
    now + 10000,
    async () => {
      await request({ id: c.id }, "DELETE"); // interrupted while loading the card
      return { events };
    },
    send,
  );
  assert.equal(count(), 1);
  await server.tick(now + 15000, () => ({ events }), send);
  assert.deepEqual(hits.sort(), [a.id, b.id, b.id].sort());
  assert.equal(count(), 0);
});
test("l’expiration d’un combat supprime toutes ses adresses sans aucun envoi", async () => {
  const { request, server, count } = fixture();
  const item = watch("paul-doumbe");
  await request(item);
  await server.tick(
    item.expires,
    () => assert.fail(),
    () => assert.fail(),
  );
  assert.equal(count(), 0);
});
test("la fréquence augmente à l’approche du combat. Un seul appel par ligue pour deux combats", async () => {
  const { request, server, send, calls } = fixture();
  const events = editorial(now, []);
  const event = { ...events[0], league: "UFC", sport: "mma" };
  const bout = event.fights.at(-1);
  assert.equal(pollAt(event, bout, now) - now, 16000);
  for (const f of event.fights.slice(0, -2)) f.state = "post";
  event.fights.at(-2).state = "in";
  assert.equal(pollAt(event, bout, now) - now, 4000);
  const other = { ...event, id: "other", fights: event.fights.map((f) => ({ ...f, id: "2" + f.id })) };
  for (const e of [event, other]) await request(watch(e.fights.at(-1).id, now, [e]));
  let reads = 0;
  await server.tick(
    now,
    (t, options) => {
      reads++;
      assert.deepEqual(options, { fresh: true, league: "ufc", liveWindow: true });
      return { events: [event, other] };
    },
    send,
  );
  assert.equal(reads, 1);
  assert.equal(calls.length, 0);
  assert.equal(lifetime({ events: [event], missing: [], now }), 4);
  assert.equal(lifetime({ events: [event], missing: [], now: now - 86400000 }), 60);
});

test("les échecs de la première vague ne bloquent pas les téléphones suivants", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { request, server, count, storage, db } = fixture();
  const events = editorial(now, []);
  for (let i = 0; i < 80; i++) await request(watch("paul-doumbe"));
  events[0].fights.at(-2).state = "post";
  const accepted = new Set();
  let refused = 0;
  const send = async (_, __, msg) => {
    if (refused++ < 36) return new Response(null, { status: 503 });
    assert(!accepted.has(msg.receipt));
    accepted.add(msg.receipt);
    return new Response();
  };
  for (const t of [now, now + 1000, now + 2000]) await server.tick(t, () => ({ events }), send);
  assert.equal(count(), 36);
  assert.equal(accepted.size, 44);
  await server.tick(now + 7000, () => ({ events }), send);
  await server.schedule();
  assert.equal(accepted.size, 80);
  assert.equal(storage.at, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM retries").get().n, 0);
});

test("le suivi de plusieurs combats se synchronise sur les mêmes cycles de quatre secondes", () => {
  const card = { ...editorial(now, [])[0], league: "UFC", sport: "mma" };
  card.fights[0].state = "in";
  const start = now + 1234;
  for (const f of card.fights.slice(1)) {
    const at = pollAt(card, f, start);
    assert.equal(at % 4000, 0);
    assert(at > start);
  }
  assert(pollAt(card, card.fights[1], start) - start <= 4000);
});

test("le réveil UFC est transmis une fois à la première entrée signalée, après un intervalle long", async () => {
  const { request, server, count, send, calls } = fixture();
  const details = [{ type: { text: "Fight Over" } }];
  const card = {
    id: "event",
    date: new Date(now).toISOString(),
    competitions: [
      { id: "opener", date: new Date(now).toISOString(), details },
      { id: "main", date: new Date(now).toISOString(), details: [] },
    ],
  };
  const { parseEvent, prepare } = await import("../src/logic.js");
  const load = (at) => ({ events: [prepare(parseEvent(card), at)] });
  const subscription = watch("main", now, load(now).events);
  await request(subscription);
  for (let i = 0; i < 45; i++) await server.tick(now + i * 4000, load, send);
  assert.equal(count(), 1);
  assert.equal(calls.length, 0);
  card.competitions[1].details = [{ type: { text: "Walkout" } }];
  await server.tick(now + 180000, load, send);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "live");
  assert.match(calls[0].title, /entrée/);
  assert.equal(calls[0].receipt, subscription.id);
  assert.equal(count(), 0);
  card.competitions[1].details = [{ type: { text: "Round Start" } }];
  await server.tick(now + 300000, load, send);
  assert.equal(calls.length, 1);
});
