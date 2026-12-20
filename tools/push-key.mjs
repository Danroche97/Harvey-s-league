// The notification signing key (VAPID), worked out from ALERTS_KEY so there's only one secret to keep.
// Shared by tools/alerts.mjs (game-day alerts) and tools/news-alert.mjs (new Fake News stories).
import crypto from 'node:crypto';
const b64u = b => Buffer.from(b).toString('base64url');
export function vapid(key){
  const d = crypto.createHash('sha256').update('harveys-league-vapid|' + key).digest();
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(d);
  return {publicKey:b64u(ecdh.getPublicKey()), privateKey:b64u(d)};
}
