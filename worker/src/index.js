import { calendar } from "./calendar.js";
import { capabilities, validTarget } from "./push.js";
import { makeWatch } from "./watch.js";
export { FightWatch } from "./watch.js";

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const scheduler = (env) => env.LIVE.get(env.LIVE.idFromName("ringside"));
const forward = (env, method, data) =>
  scheduler(env).fetch("https://scheduler.internal/", {
    method,
    body: JSON.stringify(data),
  });

async function alerts(req, env, ctx) {
  if (
    !req.headers.get("Content-Type")?.startsWith("application/json") ||
    Number(req.headers.get("Content-Length")) > 4096
  )
    return json({}, 400);
  const text = await req.text();
  if (text.length > 4096) return json({}, 400);
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    return json({}, 400);
  }
  if (req.method === "DELETE" && typeof input?.id === "string" && /^[a-f0-9-]{36}$/i.test(input.id))
    return forward(env, "DELETE", { id: input.id });
  if (req.method !== "POST" || typeof input?.fight !== "string" || !validTarget(input.target))
    return json({}, 400);
  const ip = req.headers.get("CF-Connecting-IP") || "local";
  if (env.SIGNUPS && !(await env.SIGNUPS.limit({ key: ip })).success) return json({}, 429);
  const config = capabilities(env);
  if (!(input.target.channel === "web" ? config.vapid : config.apns)) return json({}, 503);
  const now = Date.now();
  // The phone normally enrolls right after reading the programme. Reuse exactly
  // the same non-expired snapshot. The scheduler always rechecks live results.
  const { events } =
    input.fight === "test"
      ? { events: [] }
      : await snapshot(req, env, ctx, now).then((entry) => JSON.parse(entry.body));
  const watch = makeWatch(input, events, now);
  return watch ? forward(env, "POST", watch) : json({}, 409);
}

export function lifetime({ missing, now, events }) {
  if (missing.length || events.some((e) => e.stale)) return 4;
  return events.some(
    (e) =>
      e.tracking === "results" &&
      (e.fights.some((f) => f.signal === "live" || f.signal === "next") ||
        (Date.parse(e.date) < now + (e.league === "PFL" ? 5 : 1.5) * 3600000 &&
          now < Date.parse(e.date) + 12 * 3600000)),
  )
    ? 4
    : 60;
}

// The edge and the client share one expiry. A cached snapshot must never get
// another full TTL when a browser or phone revalidates it.
let recent;
async function snapshot(req, env, ctx, now) {
  const cache = globalThis.caches?.default;
  const key = new Request(new URL("/api/events/ringside-4", req.url));
  let entry = recent;
  if (!entry || entry.expires <= now) {
    const hit = await cache?.match(key).catch(() => null);
    if (hit && Number(hit.headers.get("X-Expires")) > now)
      entry = {
        expires: Number(hit.headers.get("X-Expires")),
        tag: hit.headers.get("ETag"),
        body: await hit.text(),
      };
    else {
      const data = await calendar(now);
      const ttl = lifetime(data);
      const body = JSON.stringify({ ...data, ...capabilities(env) });
      const tag = `W/"ringside-${now}"`;
      entry = { body, tag, expires: now + ttl * 1000 };
      if (cache && ctx && !data.missing.length) {
        ctx.waitUntil(
          cache
            .put(
              key,
              new Response(body, {
                headers: {
                  "Cache-Control": "public, max-age=" + ttl,
                  ETag: tag,
                  "X-Expires": String(entry.expires),
                },
              }),
            )
            .catch(() => {}),
        );
      }
    }
    if (!recent || recent.expires < entry.expires) recent = entry;
  }
  return entry;
}

async function programme(req, env, ctx) {
  const entry = await snapshot(req, env, ctx, Date.now());
  const age = Math.max(0, Math.floor((entry.expires - Date.now()) / 1000));
  const headers = {
    "Content-Type": "application/json; charset=UTF-8",
    "Cache-Control": `public, max-age=${age}, must-revalidate`,
    ETag: entry.tag,
  };
  const match = req.headers
    .get("If-None-Match")
    ?.split(",")
    .map((t) => t.trim())
    .includes(entry.tag);
  return new Response(match || req.method === "HEAD" ? null : entry.body, {
    status: match ? 304 : 200,
    headers,
  });
}

export default {
  async fetch(req, env, ctx) {
    const { pathname } = new URL(req.url);
    if (pathname === "/api/events")
      return ["GET", "HEAD"].includes(req.method) ? programme(req, env, ctx) : json({}, 405);
    if (pathname === "/api/alerts") return alerts(req, env, ctx);
    return env.ASSETS.fetch(req);
  },
};
