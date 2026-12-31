import { certificateExpiry, expiryState, parseExpiryDate } from "./certificate-expiry";

// Throwaway certificates made for these tests
const UTC_TIME = `-----BEGIN CERTIFICATE-----
MIIBUTCCAQOgAwIBAgIURTjAUhuz/a+jd3DQ3ZB96IlsZYgwBQYDK2VwMB4xHDAa
BgNVBAMME2VkMjU1MTkuZXhhbXBsZS5jb20wHhcNMjYwMTAxMDAwMDAwWhcNNDkx
MjMxMjM1OTU5WjAeMRwwGgYDVQQDDBNlZDI1NTE5LmV4YW1wbGUuY29tMCowBQYD
K2VwAyEAZ235mtnHWQEuv+ALIRmvyY1UK1yma7rXddfgOp6y0rSjUzBRMB0GA1Ud
DgQWBBQGUAOnNNoJ7/2e22uIZcC02VunJTAfBgNVHSMEGDAWgBQGUAOnNNoJ7/2e
22uIZcC02VunJTAPBgNVHRMBAf8EBTADAQH/MAUGAytlcANBAIJDaFZMHaJ+cKn+
rNgISsOg/0N74bZl0qk1ZxP9HSuRtwvZ41zJiweBBnFrFSIz6qKuUU6wcVmdSSuX
ljdtvwQ=
-----END CERTIFICATE-----`;

const GENERALIZED_TIME = `-----BEGIN CERTIFICATE-----
MIIBiDCCAS+gAwIBAgIUIqaWWnyvQaIcfMGVb3b7dR7p0UgwCgYIKoZIzj0EAwIw
GTEXMBUGA1UEAwwOZWMuZXhhbXBsZS5jb20wIBcNMjYwMTAxMDAwMDAwWhgPMjA1
MDAxMDEwMDAwMDBaMBkxFzAVBgNVBAMMDmVjLmV4YW1wbGUuY29tMFkwEwYHKoZI
zj0CAQYIKoZIzj0DAQcDQgAEm6qtG5cVTgFqiSZYgXDSaqf3CZOM3MosUeKtI2AB
8tl03qkQaMMhck883CdHUuZx8ttcBfU+7GaKQ93yLLhU/aNTMFEwHQYDVR0OBBYE
FMz1KGSoBpcLtDvkqtwNR5xoSjOfMB8GA1UdIwQYMBaAFMz1KGSoBpcLtDvkqtwN
R5xoSjOfMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgFOdZH1XH
fStgTIHDHuEJAZ7QB0ARZb1wrjJp928m138CICl/l1mycQ+3eIn3HxWEveOPXk83
rff2IeVcHT1JYOWa
-----END CERTIFICATE-----`;

const VERSION_1 = `-----BEGIN CERTIFICATE-----
MIHsMIGfAhQOaLQiZiA+P8AAJHssLDf2nImr0DAFBgMrZXAwGTEXMBUGA1UEAwwO
djEuZXhhbXBsZS5jb20wHhcNMjYwMTAxMDAwMDAwWhcNMzAwNjE1MDgwOTEwWjAZ
MRcwFQYDVQQDDA52MS5leGFtcGxlLmNvbTAqMAUGAytlcAMhAGdt+ZrZx1kBLr/g
CyEZr8mNVCtcpmu613XX4DqestK0MAUGAytlcANBAEIEXw1nk0sqkc3vGqaZI7he
sQ7MicCed8tAB1eHZ4g9yDB4a4AR0VYIH8fLfxz/DBKO8Il4m9CvSZXpqximiA4=
-----END CERTIFICATE-----`;

const expiry = (value: string) => certificateExpiry(value)?.toISOString() ?? null;

const der = (tag: number, ...content: number[]): number[] => [tag, content.length, ...content];
const text = (value: string) => [...value].map((c) => c.charCodeAt(0));

/** Only the parts which are read, with any text as the end. */
function certificate(tag: number, notAfter: string): string {
  const skipped = [...der(0x02, 1), ...der(0x30), ...der(0x30)];
  const validity = der(
    0x30,
    ...der(0x17, ...text("260101000000Z")),
    ...der(tag, ...text(notAfter)),
  );
  const bytes = der(0x30, ...der(0x30, ...skipped, ...validity));
  return pem(Uint8Array.from(bytes));
}

const pem = (bytes: Uint8Array) =>
  `-----BEGIN CERTIFICATE-----\n${btoa(String.fromCharCode(...bytes))}\n-----END CERTIFICATE-----`;

const bytesOf = (value: string) =>
  Uint8Array.from(atob(value.replace(/-----[^-]*-----|\s/g, "")), (c) => c.charCodeAt(0));

describe("certificate expiry", () => {
  it.each([
    ["UTCTime", UTC_TIME, "2049-12-31T23:59:59.000Z"],
    ["GeneralizedTime", GENERALIZED_TIME, "2050-01-01T00:00:00.000Z"],
    ["no version", VERSION_1, "2030-06-15T08:09:10.000Z"],
    ["Windows line breaks", UTC_TIME.replace(/\n/g, "\r\n"), "2049-12-31T23:59:59.000Z"],
    ["text around it", `the key:\n${UTC_TIME}\nand more`, "2049-12-31T23:59:59.000Z"],
  ])("reads a certificate with %s", (_, value, date) => {
    expect(expiry(value)).toBe(date);
  });

  it("reads UTCTime years from 50 on as 19xx", () => {
    expect(expiry(certificate(0x17, "500101000000Z"))).toBe("1950-01-01T00:00:00.000Z");
    expect(expiry(certificate(0x17, "491231000000Z"))).toBe("2049-12-31T00:00:00.000Z");
  });

  it("takes the earliest of all certificates and leaves out what can't be read", () => {
    const damaged = "-----BEGIN CERTIFICATE-----\n!!!\n-----END CERTIFICATE-----";
    expect(expiry([GENERALIZED_TIME, damaged, VERSION_1, UTC_TIME].join("\n"))).toBe(
      "2030-06-15T08:09:10.000Z",
    );
  });

  it.each([
    "",
    "hunter2",
    "-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----",
    "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
    UTC_TIME.replace("-----END CERTIFICATE-----", ""),
    UTC_TIME.replace(/CERTIFICATE/g, "PRIVATE KEY"),
    certificate(0x17, "270230000000Z"),
    certificate(0x17, "271301000000Z"),
    certificate(0x17, "2701010000Z"),
    certificate(0x02, "270101000000Z"),
    certificate(0x18, "270101000000Z"),
  ])("has no date for %j", (value) => {
    expect(certificateExpiry(value)).toBeNull();
  });

  it("reads the Base64 like the other clients", () => {
    expect(expiry(UTC_TIME.replace("MIIB", "MIIB \t\f"))).toBe("2049-12-31T23:59:59.000Z");
    for (const value of [
      UTC_TIME.replace("MIIB", "MIIB\v"),
      UTC_TIME.replace("MIIB", "MIIB\u00a0"),
      // Without the padding, and with bits set which the padding drops
      UTC_TIME.replace("vwQ=", "vwQ"),
      UTC_TIME.replace("vwQ=", "vwR="),
    ]) {
      expect(certificateExpiry(value)).toBeNull();
    }
  });

  it("never throws, whatever the bytes are", () => {
    const bytes = bytesOf(UTC_TIME);
    for (let length = 0; length < bytes.length; length++) {
      expect(certificateExpiry(pem(bytes.subarray(0, length)))).toBeNull();
    }
    for (let at = 0; at < bytes.length; at++) {
      for (const byte of [0x00, 0x7f, 0x80, 0x83, 0xff, bytes[at] ^ 1]) {
        const changed = bytes.slice();
        changed[at] = byte;
        const date = certificateExpiry(pem(changed));
        expect(date == null || !isNaN(date.getTime())).toBe(true);
      }
    }
  });

  it("only takes a stored date which is written as expected", () => {
    expect(parseExpiryDate("2027-03-01T12:00:00Z")?.getTime()).toBe(Date.UTC(2027, 2, 1, 12));
    for (const value of [null, "", "soon", "2027-03-01", "2027-02-30T00:00:00Z", "<b>2027</b>"]) {
      expect(parseExpiryDate(value)).toBeNull();
    }
  });

  it("calls the next 14 days soon", () => {
    jest.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
    const state = (date: string) => expiryState(new Date(date));
    expect(state("2026-12-31T23:59:59Z")).toBe("expired");
    expect(state("2027-01-01T00:00:00Z")).toBe("soon");
    expect(state("2027-01-15T00:00:00Z")).toBe("soon");
    expect(state("2027-01-15T00:00:01Z")).toBe("later");
    jest.useRealTimers();
  });
});
