// Full APNs request in workerd with a disposable key and a local sink for all outbound traffic.
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const { outputFiles } = await build({
  entryPoints: ["src/index.js"],
  write: false,
  bundle: true,
  format: "esm",
  target: "es2023",
});
const calls = [];
const segment = new Date(Date.now() - 900000).toISOString();
let result = false;
const bout = (id, state) => ({
  id,
  date: segment,
  status: { type: { state } },
  competitors: [{ athlete: { displayName: "A" } }, { athlete: { displayName: "B" } }],
});
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2025-09-01",
    durableObjects: { LIVE: { className: "FightWatch", useSQLite: true } },
    bindings: {
      APNS_KEY: privateKey.export({ format: "pem", type: "pkcs8" }),
      APNS_BUNDLE_ID: "test",
      APNS_KEY_ID: "test",
      APPLE_TEAM_ID: "test",
    },
    outboundService: async (r) => {
      if (r.url.includes("apple.com/3/device/")) {
        calls.push(await r.json());
        return Response.json({ ok: true });
      }
      if (r.url.includes("/mma/ufc/scoreboard"))
        return Response.json({
          events: [
            {
              id: "event",
              date: segment,
              competitions: [bout("first", result ? "post" : "in"), bout("target", "pre")],
            },
          ],
        });
      return Response.json({ events: [] });
    },
  }),
);
const alerts = (data, method = "POST") =>
  mf.dispatchFetch("https://test.worker.dev/api/alerts", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
async function run() {
  const t = Date.now();
  const url = "https://test.worker.dev/api/events";
  const r = await mf.dispatchFetch(url);
  assert.equal(r.status, 200);
  const tag = r.headers.get("ETag");
  assert.equal((await r.json()).apns, true);
  assert.equal((await mf.dispatchFetch(url, { headers: { "If-None-Match": tag } })).status, 304);
  const input = {
    fight: "test",
    target: { channel: "ios", sandbox: false, liveOnly: true, fallbackSound: true, token: "a".repeat(64) },
  };
  const a = await alerts(input);
  console.log("enroll", a.status);
  assert.equal(a.status, 201);
  const { id } = await a.json();
  const b = await alerts(input);
  const del = await alerts({ id: (await b.json()).id }, "DELETE");
  assert.equal(del.status, 200);
  const live = await alerts({ ...input, fight: "target" });
  assert.equal(live.status, 201);
  const registration = await live.json();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(calls.length, 0);
  result = true;
  const finished = Date.now();
  await new Promise((r) => setTimeout(r, 6400));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].receipt, registration.id);
  assert.equal(calls[0].fight, "target");
  assert.equal(calls[0].action, "next");
  assert.equal(calls[0].aps.sound, "RingPulse.wav");
  console.log("previous fight finished to push in ms", calls[0].sentAt - finished);
  await new Promise((r) => setTimeout(r, 16000));
  console.log("elapsed", Date.now() - t, "pushes", calls.length);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].receipt, id);
  assert.equal(calls[1].action, "next");
  assert.equal(calls[1].fight, "test");
  console.log("Server to APNs simulated in workerd OK");
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => mf.dispose());
