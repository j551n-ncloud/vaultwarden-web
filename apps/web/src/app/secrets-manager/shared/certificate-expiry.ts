/**
 * When a certificate runs out. The server can't read values, so whoever writes one also writes this date.
 *
 * A value comes from whoever can write the secret. So nothing here may throw, loop or take long, whatever it contains.
 */

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----([^-]*)-----END CERTIFICATE-----/g;

/** "Soon" in the list, the dialog and the warning. */
const SOON_MS = 14 * 24 * 60 * 60 * 1000;

const SEQUENCE = 0x30;
const UTC_TIME = 0x17;
const GENERALIZED_TIME = 0x18;

/** The DER element which starts at `at`, `null` when it doesn't fit before `limit`. */
function element(der: Uint8Array, at: number, limit: number) {
  let start = at + 2;
  let length = der[at + 1];
  if (length & 0x80) {
    const bytes = length & 0x7f;
    // More than any value can hold, and without a length it isn't DER
    if (bytes < 1 || bytes > 3) {
      return null;
    }
    length = 0;
    for (let index = 0; index < bytes; index++) {
      length = length * 256 + der[start++];
    }
  }
  const end = start + length;
  // Also false for `NaN`, which comes from reading behind the last byte
  return end <= limit ? { tag: der[at], start, end } : null;
}

/** `null` when it isn't a date which exists, written as `YYYY-MM-DDTHH:MM:SSZ`. */
export function parseExpiryDate(text: string | null): Date | null {
  if (text == null || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(text)) {
    return null;
  }
  const date = new Date(text);
  // Otherwise the 30th of February becomes a day in March
  return !isNaN(date.getTime()) && date.toISOString().startsWith(text.slice(0, -1)) ? date : null;
}

function notAfter(der: Uint8Array): Date | null {
  const certificate = element(der, 0, der.length);
  const signed = certificate && element(der, certificate.start, certificate.end);
  if (certificate?.tag !== SEQUENCE || signed?.tag !== SEQUENCE) {
    return null;
  }
  let next = element(der, signed.start, signed.end);
  // The version is left out in old certificates
  if (next?.tag === 0xa0) {
    next = element(der, next.end, signed.end);
  }
  // Serial number, signature and issuer come before the validity
  for (let skipped = 0; skipped < 3 && next; skipped++) {
    next = element(der, next.end, signed.end);
  }
  if (next?.tag !== SEQUENCE) {
    return null;
  }
  const notBefore = element(der, next.start, next.end);
  const time = notBefore && element(der, notBefore.end, next.end);
  const digits = time?.tag === UTC_TIME ? 12 : time?.tag === GENERALIZED_TIME ? 14 : 0;
  if (!time || !digits || time.end - time.start !== digits + 1) {
    return null;
  }
  let text = String.fromCharCode(...der.subarray(time.start, time.end));
  if (time.tag === UTC_TIME) {
    text = (text >= "50" ? "19" : "20") + text;
  }
  return parseExpiryDate(text.replace(/^(....)(..)(..)(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z"));
}

/** The earliest end of all certificates in the value, `null` without one which can be read. */
export function certificateExpiry(value: string): Date | null {
  let earliest: Date | null = null;
  for (const [, base64] of value.matchAll(PEM_BLOCK)) {
    let date: Date | null;
    try {
      // Every client has to read the same: only ASCII white space, and nothing which `atob` lets pass
      const text = base64.replace(/[\t\n\f\r ]/g, "");
      const bytes = atob(text);
      if (btoa(bytes) !== text) {
        continue;
      }
      date = notAfter(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
    } catch {
      // Not Base64
      continue;
    }
    if (date && (earliest == null || date < earliest)) {
      earliest = date;
    }
  }
  return earliest;
}

export function expiryState(date: Date): "expired" | "soon" | "later" {
  const left = date.getTime() - Date.now();
  return left < 0 ? "expired" : left <= SOON_MS ? "soon" : "later";
}
