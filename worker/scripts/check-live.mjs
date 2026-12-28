// Public read-only smoke check. No device token or private credentials needed.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { signal } from "../src/logic.js";
const site = "https://ufc-reveil.ufc-reveil.workers.dev";
const until = process.argv[2] ? Date.parse(process.argv[2]) : Date.now();
assert(Number.isFinite(until), "Supply the optional stop time in ISO 8601 format.");
const ms = () => Math.round(performance.now());

async function check() {
  const get = async (path, options = {}) => {
    const start = ms();
    const res = await fetch(site + path, { ...options, signal: AbortSignal.timeout(12000) });
    assert(res.ok || res.status === 304, path + " HTTP " + res.status);
    const body = await res.text();
    return { res, body, duration: ms() - start };
  };
  const home = await get("/");
  assert(home.body.includes("Ringside") && home.body.includes("app.js"));
  const { res, body, duration } = await get("/api/events");
  const current = JSON.parse(body);
  const { events, missing, now, apns } = current;
  const age = Math.round((Date.now() - now) / 1000);
  assert(apns && current.vapid && events.length > 0, "Programme or push unavailable");
  assert(Math.abs(age) < 120, "Outdated response");
  const ids = new Set();
  for (const event of events) {
    assert(event.fights.length && event.id);
    for (const fight of event.fights) {
      assert(!ids.has(fight.id), "Duplicate bout " + fight.id);
      ids.add(fight.id);
      assert.equal(fight.signal, signal(event, fight, now), "Inconsistent signal for " + fight.id);
      if (event.stale || event.tracking !== "results") {
        assert(!["next", "live"].includes(fight.signal), "Unverified alarm");
      }
    }
  }
  const tag = res.headers.get("etag");
  assert(tag && res.headers.get("cache-control").includes("must-revalidate"));
  const repeat = await get("/api/events", { headers: { "If-None-Match": tag } });
  if (repeat.res.status === 200) assert.notEqual(repeat.res.headers.get("etag"), tag);
  for (const artwork of new Set(
    events.map((e) => e.artwork).filter((path) => path?.startsWith("/assets/")),
  )) {
    const poster = await get(artwork, { method: "HEAD" });
    assert(poster.res.headers.get("content-type").startsWith("image/"));
  }
  return {
    cards: events.length,
    bouts: ids.size,
    age,
    missing,
    pageMs: home.duration,
    apiMs: duration,
    repeatMs: repeat.duration,
    conditional: repeat.res.status,
    edge: res.headers.get("cf-ray")?.split("-").at(-1),
  };
}

async function sample() {
  const at = new Date().toISOString();
  try {
    const status = await check();
    console.log(JSON.stringify({ at, ...status }));
    return status.missing.length === 0;
  } catch (error) {
    console.log(JSON.stringify({ at, error: String(error) }));
    return false;
  }
}

let failures = 0;
do {
  failures = (await sample()) ? 0 : failures + 1;
  if (failures >= 3 || Date.now() + 20000 >= until) break;
  await delay(Math.min(failures ? 30000 : 600000, until - Date.now() - 15000));
} while (Date.now() < until);
if (failures) process.exitCode = 1;
