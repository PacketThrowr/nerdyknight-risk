import { createPublicKey, verify, type KeyObject } from "node:crypto";

// Discord signs every interaction request with the application's Ed25519
// key: signature = sign(timestamp + raw body). Requests that don't verify
// must be refused with 401 (Discord tests this when you save the URL).
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function publicKeyFromHex(hex: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, "hex")]), format: "der", type: "spki" });
}

export function verifyDiscordRequest(key: KeyObject, signatureHex: string | undefined, timestamp: string | undefined, body: Buffer): boolean {
  if (!signatureHex || !timestamp || !/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
  // Refuse stale or future timestamps (replays), allowing some clock skew.
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  try {
    return verify(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signatureHex, "hex"));
  } catch {
    return false;
  }
}
