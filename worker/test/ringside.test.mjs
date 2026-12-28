import { test } from "node:test";
import assert from "node:assert/strict";
import { boxingResults, editorial } from "../src/calendar.js";
import { signal } from "../src/logic.js";
import { validTarget, deliver } from "../src/push.js";
import { calendarFile } from "../public/ics.js";
import { execFileSync } from "node:child_process";

const now = Date.parse("2026-12-24T17:00:00Z");
const lines = (result) =>
  boxingResults(
    JSON.stringify({
      articleBody:
        "Paul vs. Doumbe Main Card (DAZN)\nJake Paul vs. Cedric Doumbe\n" +
        result +
        "\nPaul vs. Doumbe Prelims (live)",
    }),
  );
const finished = lines("Mikaela Mayer def. Chantelle Cameron via decision");
test("Dubaï : seule une ligne de résultat déclenche l’alerte du combat suivant", () => {
  assert.equal(boxingResults("<html>blocked</html>"), null);
  assert.equal(editorial(now)[0].stale, true);
  const event = editorial(now, lines("Chantelle Cameron vs. Mikaela Mayer"))[0];
  const f = event.fights.at(-1);
  assert.equal(f.signal, "wait");
  assert.equal(f.est, Date.parse("2026-12-24T22:00Z"));
  assert.equal(editorial(now, finished)[0].fights.at(-1).signal, "next");
  assert.match(calendarFile(f), /DTSTART:20261224T220000Z\r\n/);
  assert.match(calendarFile(f), /TRIGGER:-PT10M/);
  assert.ok(!editorial(now + 86400000).some((e) => e.id === event.id));
});
test("horaires seuls : alerte à moins dix et aucune alerte tardive", () => {
  const e = editorial(now)[1],
    f = e.fights.at(-1);
  assert.equal(signal(e, f, f.est - 600001), "wait");
  assert.equal(signal(e, f, f.est - 600000), "time");
  assert.equal(signal(e, f, f.est + 3600000), "over");
  f.status = "STATUS_CANCELLED";
  assert.equal(signal(e, f, f.est), "cancel");
});
test("les notifications n’acceptent pas de destination ou de jeton arbitraire", () => {
  const subscription = {
    endpoint: "https://web.push.apple.com/abc",
    keys: { auth: "a".repeat(22), p256dh: "a".repeat(87) },
  };
  assert.ok(validTarget({ channel: "web", subscription }));
  for (const endpoint of [
    "http://web.push.apple.com",
    "https://web.push.apple.com.example.org",
    "https://localhost",
  ])
    assert.ok(!validTarget({ channel: "web", subscription: { ...subscription, endpoint } }));
  assert.ok(!validTarget({ channel: "ios", token: "bad", sandbox: false }));
});
test("Web Push construit une requête valide sans envoi extérieur", async (context) => {
  const env = JSON.parse(execFileSync(process.execPath, ["scripts/vapid.mjs"]));
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const p256dh = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
  const target = {
    channel: "web",
    subscription: { endpoint: "https://web.push.apple.com/test", keys: { p256dh, auth: "a".repeat(22) } },
  };
  context.mock.method(globalThis, "fetch", async (url, payload) => {
    assert.equal(url, target.subscription.endpoint);
    assert.equal(payload.headers["content-encoding"], "aes128gcm");
    assert.equal(payload.redirect, "manual");
    return new Response(null, { status: 201 });
  });
  assert.equal(
    (await deliver({ ...env, VAPID_SUBJECT: "https://example.org" }, target, { title: "Test" })).status,
    201,
  );
});

test("APNs distingue le réveil anticipé de la notification visible", async (context) => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const key = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  const env = {
    APNS_KEY: "-----BEGIN PRIVATE KEY-----\n" + key + "\n-----END PRIVATE KEY-----",
    APPLE_TEAM_ID: "test",
    APNS_KEY_ID: "test",
    APNS_BUNDLE_ID: "app.test",
  };
  const requests = [];
  context.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, headers: init.headers, ...JSON.parse(init.body) });
    return new Response(null, { status: 200 });
  });
  const target = { channel: "ios", token: "a".repeat(64), sandbox: false };
  const message = { id: "paul-doumbe", title: "Alerte", body: "Test" };
  await deliver(env, target, message);
  await deliver(env, { ...target, early: true }, message);
  await deliver(env, { ...target, liveOnly: true }, { ...message, action: "next", receipt: "abc" });
  await deliver(
    env,
    { ...target, liveOnly: true, fallbackSound: true },
    { ...message, action: "next", receipt: "abc" },
  );
  await deliver(
    env,
    { ...target, liveOnly: true, fallbackSound: true },
    { ...message, action: "cancel", receipt: "abc" },
  );
  assert.equal(requests[3].aps.sound, "RingPulse.wav");
  assert.equal(requests[4].aps.sound, undefined);
  assert.equal(requests[2].aps["content-available"], 1);
  assert.equal(requests[2].aps.sound, "default");
  assert.equal(requests[2].receipt, "abc");
  assert.equal(requests[2].action, "next");
  assert.ok(Math.abs(Date.now() - requests[2].sentAt) < 5000);
  assert.equal(requests[0].headers["apns-push-type"], "alert");
  assert.equal(requests[0].aps.sound, "default");
  assert.equal(requests[1].headers["apns-priority"], "5");
  assert.deepEqual(requests[1].aps, { "content-available": 1 });
  assert.notEqual(requests[0].headers["apns-collapse-id"], requests[1].headers["apns-collapse-id"]);
});

test("le premier combat MMA attend le direct, sans réveil à moins dix", () => {
  const fight = { id: "1", state: "pre", est: now };
  const event = { tracking: "results", sport: "mma", fights: [fight] };
  assert.equal(signal(event, fight, now + 3600000), "wait");
  fight.state = "in";
  assert.equal(signal(event, fight, now + 3600000), "live");
});
