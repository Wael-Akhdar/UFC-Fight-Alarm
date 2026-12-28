// Redirect stdout to "wrangler secret bulk". Never print private keys to the terminal.
import { generateKeyPairSync } from "node:crypto";
if (process.stdout.isTTY) throw new Error("Utilise un tube vers wrangler secret bulk.");
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y, d } = privateKey.export({ format: "jwk" });
console.log(
  JSON.stringify({
    VAPID_PUBLIC_KEY: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(x, "base64url"),
      Buffer.from(y, "base64url"),
    ]).toString("base64url"),
    VAPID_PRIVATE_KEY: d,
  }),
);
