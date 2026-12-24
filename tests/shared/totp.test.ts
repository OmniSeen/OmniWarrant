import { describe, expect, test } from "bun:test";
import { credentialSchema, engagementInputSchema, engagementPatchSchema } from "../../src/shared/pentest";
import { MAX_TOTP_CHARS, MAX_TOTP_INPUT, MIN_TOTP_CHARS, TOTP_SETTINGS_PROBLEM, TOTP_SHAPE_PROBLEM, readTotpSecret, totpSecretProblem } from "../../src/shared/totp";

/**
 * A test account's one-time-code secret is what an authenticator app is set up with. It is read in the forms an app shows,
 * kept in one plain form that the engine reads, and a text that is not one is refused without being repeated.
 */

const SECRET = "JBSWY3DPEHPK3PXP";

describe("what is read as a secret", () => {
  test("the secret as an app shows it, in either case, in groups or with hyphens, and with its padding", () => {
    for (const typed of [SECRET, "jbswy3dpehpk3pxp", "JBSW Y3DP EHPK 3PXP", "jbsw-y3dp-ehpk-3pxp", "  JBSWY3DPEHPK3PXP\n", "JBSWY3DPEHPK3PXP====", "jbsw y3dp\tehpk\n3pxp"]) {
      expect(readTotpSecret(typed)).toEqual({ secret: SECRET });
    }
  });

  test("the address a setup QR code holds gives its secret, whatever the label and the issuer", () => {
    expect(readTotpSecret(`otpauth://totp/Shop:ana@example.com?secret=${SECRET}&issuer=Shop`)).toEqual({ secret: SECRET });
    expect(readTotpSecret(`OTPAUTH://TOTP/ana?secret=${SECRET.toLowerCase()}&algorithm=sha1&digits=6&period=30`)).toEqual({ secret: SECRET });
    expect(readTotpSecret(` otpauth://totp/x?issuer=Shop&secret=jbsw%20y3dp%20ehpk%203pxp `)).toEqual({ secret: SECRET });
  });

  test("a setup that is not the standard one is refused, because the codes it would give are not the ones the target asks for", () => {
    for (const query of ["algorithm=SHA256", "algorithm=SHA512", "digits=8", "digits=7", "period=60", "period=15"]) {
      expect(readTotpSecret(`otpauth://totp/x?secret=${SECRET}&${query}`)).toEqual({ problem: TOTP_SETTINGS_PROBLEM });
    }
    expect(readTotpSecret(`otpauth://hotp/x?secret=${SECRET}&counter=1`)).toEqual({ problem: "Only a time-based (TOTP) setup address is supported." });
  });

  test("what is not a secret is refused: too short, too long, not base32, an incomplete last group, an address without one", () => {
    const refused = [
      "", " ", "short", SECRET.slice(0, MIN_TOTP_CHARS - 1), "A".repeat(MAX_TOTP_CHARS + 1), "A".repeat(MAX_TOTP_INPUT + 1),
      "JBSWY3DPEHPK3PX1", "JBSWY3DPEHPK3PX!", "JBSWY3DPEHPK3PX0", "JBSWY3DPEHPK3PX8", "JBSWY3DPEHPK3PXP-?", "my-own-password-1", "p@ssw0rd-1234-abcdefgh",
      // Base32 text ends a group of eight with 0, 2, 4, 5 or 7 characters: 1, 3 and 6 cannot be the start of a byte.
      "JBSWY3DPEHPK3PXPA", "JBSWY3DPEHPK3PXPAAA", "JBSWY3DPEHPK3PXPAAAAAA",
      "otpauth://totp/x", "otpauth://totp/x?secret=", "otpauth://totp/x?secret=short", "otpauth://", "otpauth://totp",
    ];
    for (const typed of refused) {
      const read = readTotpSecret(typed);
      expect("problem" in read ? read.problem : "").not.toBe("");
    }
    // The longest allowed, and the lengths at the edges that are whole base32.
    expect("secret" in readTotpSecret("A".repeat(MAX_TOTP_CHARS))).toBe(true);
    expect("secret" in readTotpSecret("A".repeat(MIN_TOTP_CHARS))).toBe(true);
  });

  test("what is said about a refused text never repeats it", () => {
    for (const typed of ["Hunter1-correct-horse-battery!", "JBSWY3DPEHPK3PX1-secret", "otpauth://totp/x?secret=hunter2-correct-horse&digits=8"]) {
      const problem = totpSecretProblem(typed) ?? "";
      expect(problem).not.toBe("");
      expect(problem.toLowerCase()).not.toContain("hunter");
      expect(problem).not.toContain("battery");
      expect(problem).not.toContain("JBSWY3DP");
    }
    expect(totpSecretProblem(SECRET)).toBeUndefined();
    expect(TOTP_SHAPE_PROBLEM).toContain("16 to 128");
  });
});

describe("the account schema", () => {
  const account = { label: "User A", role: "user", username: "a@example.com", password: "pass-word-a" };

  test("an account may have a secret, which is saved in the plain form, or none", () => {
    expect(credentialSchema.parse(account)).toEqual(account);
    expect(credentialSchema.parse({ ...account, totpSecret: "jbsw y3dp ehpk 3pxp" })).toEqual({ ...account, totpSecret: SECRET });
    expect(credentialSchema.parse({ ...account, totpSecret: `otpauth://totp/x?secret=${SECRET}` }).totpSecret).toBe(SECRET);
  });

  test("a secret that is not one is refused with a reason that does not repeat it, and nothing else about the account is let through", () => {
    const result = credentialSchema.safeParse({ ...account, totpSecret: "Hunter1-correct-horse-battery!" });
    expect(result.success).toBe(false);
    const said = JSON.stringify(result.error?.issues);
    expect(said).toContain("one-time-code secret");
    expect(said).not.toContain("Hunter1");
    expect(JSON.stringify(result.error)).not.toContain("Hunter1");
    expect(credentialSchema.safeParse({ ...account, totpSecret: "" }).success).toBe(false);
    expect(credentialSchema.safeParse({ ...account, totpSecret: 123456 }).success).toBe(false);
    expect(credentialSchema.safeParse({ ...account, totp_secret: SECRET }).success).toBe(false); // strict: no other name for it
  });

  test("a pentest's input and a settings edit carry the secret like they carry the password", () => {
    const input = {
      name: "Staging", targetUrl: "https://staging.example.com",
      authorization: { authorizedBy: "Ana Martin", reference: "", confirmed: true as const },
      credentials: [{ ...account, totpSecret: SECRET.toLowerCase() }],
    };
    expect(engagementInputSchema.parse(input).credentials[0]?.totpSecret).toBe(SECRET);
    expect(engagementPatchSchema.parse({ credentials: input.credentials }).credentials?.[0]?.totpSecret).toBe(SECRET);
    expect(engagementInputSchema.safeParse({ ...input, credentials: [{ ...account, totpSecret: "nope" }] }).success).toBe(false);
  });
});
