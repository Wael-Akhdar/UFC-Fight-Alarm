import { buildPushPayload } from "@block65/webcrypto-web-push";
import { importPKCS8, SignJWT } from "jose";

export function capabilities(env) {
  return {
    vapid: (env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT && env.VAPID_PUBLIC_KEY) || null,
    apns: Boolean(env.APNS_KEY && env.APNS_KEY_ID && env.APPLE_TEAM_ID && env.APNS_BUNDLE_ID),
  };
}

export function validTarget(target) {
  if (target?.channel === "ios") {
    return (
      typeof target.token === "string" &&
      /^(?:[a-f0-9]{2}){16,100}$/.test(target.token) &&
      typeof target.sandbox === "boolean"
    );
  }
  if (target?.channel !== "web") return false;
  try {
    const { endpoint, keys } = target.subscription;
    const u = new URL(endpoint);
    const hosts = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
    return (
      typeof endpoint === "string" &&
      endpoint.length < 2048 &&
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      hosts.includes(u.hostname) &&
      /^[\w-]{87}$/.test(keys.p256dh) &&
      /^[\w-]{22}$/.test(keys.auth)
    );
  } catch {
    return false;
  }
}

let jwt;
async function appleToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (!jwt || jwt.expires < now || jwt.kid !== env.APNS_KEY_ID) {
    const key = await importPKCS8(env.APNS_KEY.replaceAll("\\n", "\n").trim(), "ES256");
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: env.APNS_KEY_ID })
      .setIssuer(env.APPLE_TEAM_ID)
      .setIssuedAt(now)
      .sign(key);
    jwt = { token, kid: env.APNS_KEY_ID, expires: now + 2700 };
  }
  return jwt.token;
}

export async function deliver(env, target, message) {
  if (target.channel === "web") {
    const payload = await buildPushPayload(
      { data: JSON.stringify(message), options: { ttl: 300, urgency: "high" } },
      target.subscription,
      { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
    );
    return fetch(target.subscription.endpoint, {
      ...payload,
      redirect: "manual",
      signal: AbortSignal.timeout(6000),
    });
  }
  const early = target.early === true;
  const host = target.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  return fetch(`https://${host}/3/device/${target.token}`, {
    method: "POST",
    signal: AbortSignal.timeout(6000),
    redirect: "manual",
    headers: {
      authorization: "bearer " + (await appleToken(env)),
      "apns-topic": env.APNS_BUNDLE_ID,
      "apns-push-type": early ? "background" : "alert",
      "apns-priority": early ? "5" : "10",
      "apns-collapse-id": (early ? "alarm-" : "alert-") + message.id,
      "apns-expiration": String(Math.floor(Date.now() / 1000) + (message.id === "test" ? 30 : 180)),
    },
    body: JSON.stringify({
      aps: early
        ? { "content-available": 1 }
        : {
            ...(target.liveOnly && { "content-available": 1 }),
            alert: { title: message.title, body: message.body },
            ...(message.action !== "cancel" && {
              sound: target.liveOnly && target.fallbackSound === true ? "RingPulse.wav" : "default",
            }),
          },
      ...(target.liveOnly && { receipt: message.receipt, action: message.action, sentAt: Date.now() }),
      fight: message.id,
    }),
  });
}
