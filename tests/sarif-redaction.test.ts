import { describe, expect, test } from "bun:test";
import { CODE_OMITTED, holdsSecrets, maskShapes, quotedBy, redactShareable, removeQuoted, scrubber, withoutCodeBlocks } from "../src/core/sarif-redaction";
import { MASK, redactPatterns } from "../src/harnesses/pentest/redaction";

/**
 * The stricter masking of what is written to a file that leaves the machine (src/core/sarif-redaction.ts): the shapes that the dashboard's
 * masking leaves alone, the code a description carries, and what a finding quotes. tests/sarif.test.ts says what the SARIF file holds;
 * this says what each step does, what it leaves alone, that it is idempotent and that it cannot be made slow.
 */

const masked = (text: string) => redactShareable(text);

describe("the keys of well-known services", () => {
  const keys: [string, string][] = [
    ["an AWS access key id", "AKIAIOSFODNN7EXAMPLE"],
    ["a temporary AWS key id", "ASIAIOSFODNN7EXAMPLE"],
    ["a GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a GitHub OAuth token", "gho_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a GitHub fine-grained token", "github_pat_11ABCDEFG0abcdefghijklmnop_abcdefghijklmnopqrstuvwxyz"],
    ["a GitLab token", "glpat-abcdefghijklmnopqrst"],
    ["an OpenAI key", "sk-proj-abcdefghijklmnopqrstuvwxyz"],
    ["an Anthropic key", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a Stripe secret key", "sk_live_abcdefghijklmnop"],
    ["a Stripe restricted key", "rk_test_abcdefghijklmnop"],
    ["a Slack token", "xoxb-123456789012-abcdefghijklmnop"],
    ["a Slack webhook", "https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX"],
    ["a Discord webhook", "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789_-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"],
    ["a webhook behind another host", "https://chat.example.net/services/T01234567/B01234567/abcdefghijklmnopqrstuvwx"],
    ["a Google API key", "AIzaSyA-abcdefghijklmnopqrstuvwxyz01234"],
    ["a Google OAuth token", "ya29.a0AfH6SMBabcdefghijklmnopqrstuv"],
    ["a SendGrid key", "SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv"],
    ["an npm token", "npm_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a Hugging Face token", "hf_abcdefghijklmnopqrstuvwxyzABCDEF"],
  ];

  test("are masked wherever they stand in a sentence, whatever service they open", () => {
    for (const [name, key] of keys) {
      expect(masked(`The value ${key} is in the file.`), name).toBe("The value [redacted] is in the file.");
      expect(masked(`${key}\nnext line`), name).toBe(`${MASK}\nnext line`);
      expect(masked(`("${key}")`), name).toBe(`("${MASK}")`);
    }
  });

  test("are not taken for a word that holds the same letters", () => {
    const prose = [
      "The task-management-service-handler reads the disk-encryption-key-rotation setting and a risk-assessment-score.",
      "The prefixes ghp_ and sk- and AKIA and xoxb- are how services name their keys.", "A key such as ghp_abc is too short to be one.",
      "Look at ASIA-Pacific and AKIAMARKET prices", "scikit-learn and sk-learn are libraries.",
    ];
    for (const text of prose) expect(masked(text), text).toBe(text);
  });
});

describe("private keys", () => {
  const body = "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun";

  test("are masked whole, whatever their kind, with the text around them kept", () => {
    for (const kind of ["RSA PRIVATE KEY", "PRIVATE KEY", "EC PRIVATE KEY", "OPENSSH PRIVATE KEY", "ENCRYPTED PRIVATE KEY", "PGP PRIVATE KEY BLOCK"]) {
      const key = `-----BEGIN ${kind}-----\n${body}\n${body}\n-----END ${kind}-----`;
      expect(masked(`Before\n${key}\nAfter`), kind).toBe("Before\n[redacted]\nAfter");
    }
    expect(masked(`One -----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY----- and two -----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY----- end`)).toBe("One [redacted] and two [redacted] end");
  });

  test("are masked when the end is missing, down to the last line of the key, and a header alone is masked alone", () => {
    expect(masked(`Cut: -----BEGIN RSA PRIVATE KEY-----\n${body}\n${body}`)).toBe("Cut: [redacted]");
    expect(masked("The file starts with -----BEGIN RSA PRIVATE KEY----- and is committed.")).toBe("The file starts with [redacted] and is committed.");
  });

  test("a certificate and a public key are not private keys", () => {
    const text = `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
    expect(masked(text)).toBe(text);
  });
});

describe("headers written in the middle of a sentence", () => {
  test("an Authorization header keeps its scheme, and a token that is not a word goes", () => {
    expect(masked("It sends Authorization: Bearer abc.def.ghi to the API")).toBe("It sends Authorization: Bearer [redacted] to the API");
    expect(masked("It sends Authorization: Basic dXNlcjpwYXNzd29yZA== over http")).toBe("It sends Authorization: Basic [redacted] over http");
    expect(masked("The Proxy-Authorization: Digest abcd1234efgh5678 header")).toBe("The Proxy-Authorization: Digest [redacted] header");
    expect(masked("Sent as authorization: ZGVhZGJlZWY6c2VjcmV0 once")).toBe("Sent as authorization: [redacted] once");
    // The full stop that ends the sentence is not part of the token.
    expect(masked("It sends Authorization: Bearer abc.def.ghi.")).toBe("It sends Authorization: Bearer [redacted].");
  });

  test("words after a header name are words", () => {
    for (const text of [
      "The Authorization: header is missing.", "It is written Authorization: Bearer token in the manual.", "The Authorization: Basic authentication scheme is weak.",
      "The Cookie: header is read.", "A Set-Cookie: flags review is missing.", "A bearer token and Bearer authentication.", "Bearer token-based sessions last an hour.",
    ]) expect(masked(text), text).toBe(text);
  });

  test("cookies keep their names and their flags, and lose their values", () => {
    expect(masked("It sends Cookie: sid=abc123; theme=dark to the page")).toBe("It sends Cookie: sid=[redacted]; theme=[redacted] to the page");
    expect(masked("The page sets Set-Cookie: sid=abc123; Path=/; HttpOnly; Secure and then redirects")).toBe("The page sets Set-Cookie: sid=[redacted]; Path=/; HttpOnly; Secure and then redirects");
  });

  test("key and token headers go when the value is not a word", () => {
    expect(masked("Call it with X-Api-Key: 9f8a7b6c5d4e3f2a1b0c and wait")).toBe("Call it with X-Api-Key: [redacted] and wait");
    expect(masked("The X-CSRF-Token: Zm9vYmFyMTIzNDU2 header is sent")).toBe("The X-CSRF-Token: [redacted] header is sent");
    expect(masked("The X-Api-Key: header is optional")).toBe("The X-Api-Key: header is optional");
  });

  test("a bearer token of eight characters or more goes when it is not a word", () => {
    expect(masked("Send Bearer abcdefgh12 now")).toBe("Send Bearer [redacted] now");
    expect(masked("Send Bearer abc.def.ghi now")).toBe("Send Bearer [redacted] now");
  });
});

describe("a name that says it is a secret, and what it is set to", () => {
  test("a quoted value goes, in the syntax of any language, with the quotes and the name kept", () => {
    const cases: [string, string][] = [
      [`password = "hunter2hunter2"`, `password = "[redacted]"`], [`PASSWORD='hunter2'`, `PASSWORD='[redacted]'`],
      [`"password": "hunter2"`, `"password": "[redacted]"`], [`'apiKey' => 'abc123def456'`, `'apiKey' => '[redacted]'`],
      [`$password = 'hunter2';`, `$password = '[redacted]';`], [`const dbPassword = "x"`, `const dbPassword = "[redacted]"`],
      [`DB_PASSWORD: "hunter2"`, `DB_PASSWORD: "[redacted]"`], [`config["secret_key"] = "s3cr3t"`, `config["secret_key"] = "[redacted]"`],
      [`token := \`abcdef\``, `token := \`[redacted]\``], [`if (password === "hunter2")`, `if (password === "[redacted]")`],
      [`aws_secret_access_key = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"`, `aws_secret_access_key = "[redacted]"`],
    ];
    for (const [text, expected] of cases) expect(masked(text), text).toBe(expected);
  });

  test("a bare value goes when it has a digit or is long, and a word does not", () => {
    expect(masked("DB_PASSWORD=hunter2hunter2 in the .env file")).toBe("DB_PASSWORD=[redacted] in the .env file");
    expect(masked("The default password: admin123 works")).toBe("The default password: [redacted] works");
    expect(masked("Set token=abcdefghijklmnopqrstuvwxyz now")).toBe("Set token=[redacted] now");
    for (const text of ["The password: must be long.", "Missing token: expires early.", "token = tokens[index]", "session = db.session", "password = required"]) expect(masked(text), text).toBe(text);
  });

  test("a name that is the middle or the start of another word is not a name", () => {
    for (const text of ['bypass = "enabled"', 'compass = "north"', 'passenger = "Bob"', 'tokenizer = "regex"', 'secretary = "Ana"', 'passage: "the text"']) expect(masked(text), text).toBe(text);
  });

  test("a value that is already masked is left as it is", () => {
    for (const text of [`password = "[redacted]"`, "password=[redacted]", "Authorization: Bearer [redacted]", "?token=[redacted]", "Cookie: a=[redacted]; b=[redacted]"]) expect(masked(text), text).toBe(text);
  });
});

describe("credentials given to a command", () => {
  test("lose their password and keep their user name", () => {
    expect(masked("Run curl -u admin:hunter2hunter2 https://x.example.com/ once")).toBe("Run curl -u admin:[redacted] https://x.example.com/ once");
    expect(masked("Run curl -sSu 'admin:hunter2hunter2' https://x.example.com/")).toBe("Run curl -sSu 'admin:[redacted]' https://x.example.com/");
    expect(masked("Run curl --user=admin:p4ss --proxy-user ana:p5ss https://x.example.com/")).toBe("Run curl --user=admin:[redacted] --proxy-user ana:[redacted] https://x.example.com/");
    expect(masked("Run wget --password=hunter2 --http-password hunter3 https://x.example.com/")).toBe("Run wget --password=[redacted] --http-password [redacted] https://x.example.com/");
  });

  test("a flag that is not about a user is left alone", () => {
    for (const text of ["Run sort -u names.txt and uniq -u twice", "The -u flag of curl and the --user option are read", "Use --password-file secrets.txt for it", "Run ls -u --no-user:x"]) expect(masked(text), text).toBe(text);
  });
});

describe("a value in an address", () => {
  test("a query, a fragment and a path parameter that carry a secret or a session id lose their value", () => {
    expect(masked("Open https://app.example.com/cb#access_token=abc123&token_type=bearer now")).toBe("Open https://app.example.com/cb#access_token=[redacted]&token_type=bearer now");
    expect(masked("It follows /orders/2;jsessionid=ABCDEF123?x=1 for the page")).toBe("It follows /orders/2;jsessionid=[redacted]?x=1 for the page");
    expect(masked("Visit /a?sid=abc123&page=2 and /b;PHPSESSID=xyz789 and /d?_csrf=tok123")).toBe("Visit /a?sid=[redacted]&page=2 and /b;PHPSESSID=[redacted] and /d?_csrf=[redacted]");
    expect(masked("Open /login?next=/home&code=123456 once")).toBe("Open /login?next=/home&code=[redacted] once");
  });

  test("a query that holds no secret is left as it is", () => {
    const text = "Open /search?q=books&page=2&sort=name#results and /files/report.pdf#page=3";
    expect(masked(text)).toBe(text);
  });
});

describe("a block of code", () => {
  test("is replaced, and the text around it stays", () => {
    expect(withoutCodeBlocks("a\n```js\nx()\n```\nb")).toBe(`a\n${CODE_OMITTED}\nb`);
    expect(withoutCodeBlocks("one ```a``` two ```b``` three")).toBe(`one ${CODE_OMITTED} two ${CODE_OMITTED} three`);
    // A block that is never closed runs to the end.
    expect(withoutCodeBlocks("text ```never closed\nmore")).toBe(`text ${CODE_OMITTED}`);
    expect(withoutCodeBlocks("no block, and `inline code` stays")).toBe("no block, and `inline code` stays");
  });
});

describe("what a finding quotes", () => {
  test("a secret that a name sets, a key written alone and a line of code are found, and a word is not", () => {
    const quoted = quotedBy([[
      'const dbPassword = "correct-horse-9";', 'client.connect("0f1e2d3c4b5a69788796a5b4c3d2e1f0");', 'const algorithm = "aes-256-cbc"; // TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
      'app.get("/api/v1/orders/:id", handler);', 'const token = "dev";',
    ].join("\n")], { lines: ['return db.find(tenantId, id);\n  }\nx = 1;\n    await next();'] });
    expect(quoted.values.sort()).toEqual(["0f1e2d3c4b5a69788796a5b4c3d2e1f0", "correct-horse-9"]);
    expect(quoted.short).toEqual(["dev"]);
    // The lines to keep out are those that say something: a closing brace and a short statement are not.
    expect(quoted.lines).toEqual(["return db.find(tenantId, id);", "await next();"]);
  });

  test("a finding about a secret has every literal and every token with a digit in it, whatever its name", () => {
    const quoted = quotedBy(['new Signer("zz-literal-value-xyz", "second literal", "x");\nconst raw = prefix_live_9f8e7d6c5b;'], { strict: true });
    expect(quoted.values.sort()).toEqual(["prefix_live_9f8e7d6c5b", "second literal", "zz-literal-value-xyz"]);
    expect(quoted.short).toEqual([]);
  });

  test("takes a value out wherever it comes back, a short one only where it is quoted, and a line only when it is copied whole", () => {
    const remove = removeQuoted({ values: ["hunter2hunter2", "hunter2"], short: ["dev"], lines: ["return db.find(tenantId, id);"], strict: false });
    expect(remove("The password hunter2hunter2 and hunter2, or xhunter2y.")).toBe("The password [redacted] and [redacted], or x[redacted]y.");
    expect(remove(`The token is "dev" or 'dev' or \`dev\`, not a dev server or devices.`)).toBe(`The token is "[redacted]" or '[redacted]' or \`[redacted]\`, not a dev server or devices.`);
    // The same line with other whitespace is the same line.
    expect(remove("It runs `return   db.find(tenantId,\n id);` and `db.find(tenantId, id)` alone.")).toBe(`It runs \`${CODE_OMITTED}\` and \`db.find(tenantId, id)\` alone.`);
    expect(remove("It runs `return db.find(tenantId, id)` without its semicolon.")).toBe("It runs `return db.find(tenantId, id)` without its semicolon.");
    expect(remove("It runs return db.find(tenantId, id); here.")).toBe(`It runs ${CODE_OMITTED} here.`);
  });

  test("a finding about a secret loses any hex or base64 key its texts hold, even one its evidence never quoted, and others keep them", () => {
    const text = "Rotate 9f8a7b6c5d4e3f2a1b0c9f8a7b6c5d4e and c2VjcmV0LWtleS1ieXRlcy0xMjM0NTY3OA== now, not the commit 3f786850e387550fdab836ed7e6dc881de23001b";
    const strict = scrubber(quotedBy(["nothing to quote here"], { strict: true }));
    expect(strict(text)).toBe("Rotate [redacted] and [redacted] now, not the commit [redacted]");
    // A finding that is not about a secret keeps the hashes and the identifiers its texts name: what its evidence quotes is all that goes.
    expect(scrubber(quotedBy(["nothing to quote here"]))(text)).toBe(text);
  });

  test("reads a bounded part of what it is given, and keeps a bounded number of values and lines", () => {
    const keys = Array.from({ length: 500 }, (_, index) => `${index.toString(16).padStart(8, "0")}${"ab12cd34".repeat(4)}`).join("\n");
    const quoted = quotedBy([keys], { lines: [Array.from({ length: 500 }, (_, index) => `const value${index} = compute(${index});`).join("\n")] });
    expect(quoted.values).toHaveLength(200);
    expect(quoted.lines).toHaveLength(40);
    // A value longer than a key can be is not kept, and text past the limit is not read.
    expect(quotedBy([`password = "${"a".repeat(600)}"`]).values).toEqual([]);
    expect(quotedBy([`${"x ".repeat(25_000)}password = "hunter2hunter2"`]).values).toEqual([]);
    expect(quotedBy([undefined, null, 5, { password: "x" }, ["password = 'hunter2hunter2'", 7]]).values).toEqual(["hunter2hunter2"]);
  });

  test("a scrubber takes out what was quoted and then masks the shapes, and does it only once", () => {
    const scrub = scrubber(quotedBy(['password = "hunter2hunter2";\nreturn db.find(id) // tenant'], { lines: ['password = "hunter2hunter2";\nreturn db.find(id) // tenant'] }));
    const text = 'It copies return db.find(id) // tenant, with hunter2hunter2 and AKIAIOSFODNN7EXAMPLE and Authorization: Bearer abc.def.ghi.';
    const once = scrub(text);
    expect(once).toBe(`It copies ${CODE_OMITTED}, with [redacted] and [redacted] and Authorization: Bearer [redacted].`);
    expect(scrub(once)).toBe(once);
  });
});

describe("a finding about a secret", () => {
  test("is told by its CWE, by the CWE the model claimed, or by a title that names a secret and where it sits", () => {
    const yes: Parameters<typeof holdsSecrets>[0][] = [
      { cwe: "CWE-798" }, { cwe: "CWE-259" }, { cwe: "CWE-321" }, { cwe: "CWE-312" }, { cwe: "CWE-0", cweClaimed: "CWE-798" },
      { title: "Hard-coded credentials" }, { title: "Hardcoded secret" }, { title: "API key committed to the repository" }, { title: "Private key checked in" },
      { title: "Database password in the source" }, { title: "Token stored in plain text" }, { title: "Secret exposed to the client bundle" },
    ];
    const no: Parameters<typeof holdsSecrets>[0][] = [
      { cwe: "CWE-862", title: "Unscoped lookup" }, { cwe: "CWE-352", title: "Missing CSRF token on the form" }, { title: "Weak password policy" },
      { title: "Session token is not rotated after login" }, { title: "SQL injection in the key lookup" }, { cwe: "CWE-0", cweClaimed: "CWE-862" }, {},
    ];
    for (const finding of yes) expect(holdsSecrets(finding), JSON.stringify(finding)).toBe(true);
    for (const finding of no) expect(holdsSecrets(finding), JSON.stringify(finding)).toBe(false);
  });
});

describe("masking twice", () => {
  test("gives the text that masking once gives, whatever pieces of credentials a text is made of", () => {
    const pieces = [
      "Authorization: ", "Bearer ", "bearer ", "Basic ", "abc.def.ghi", "abcdefgh12", "dXNlcjpwYXNz", "Cookie: ", "Set-Cookie: ", "sid=abc123", "; ", "HttpOnly", "X-Api-Key: ", "9f8a7b6c5d4e3f2a1b0c",
      "password", " = ", ": ", "=", '"hunter2hunter2"', "'x1y2z3'", "`abc123`", "token", "secret", "api_key", "dbPassword", "bypass", "[redacted]", "?", "&", ";", "#", "jsessionid", "access_token", "code",
      "AKIAIOSFODNN7EXAMPLE", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "sk-proj-abcdefghijklmnopqrstuvwxyz", "xoxb-123456789012-abcdefghijklmnop",
      "-----BEGIN RSA PRIVATE KEY-----", "\n", "MIIEowIBAAKCAQEA", "-----END RSA PRIVATE KEY-----", "```", " ", "\n", "https://", "u:p@", "host.example.com", "/path", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl",
    ];
    let seed = 20261223;
    const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let changed = 0;
    for (let round = 0; round < 20_000; round++) {
      let text = "";
      for (let count = 1 + Math.floor(next() * 12); count > 0; count--) text += pieces[Math.floor(next() * pieces.length)];
      const once = redactShareable(text);
      if (once !== text) changed++;
      expect({ text, again: redactShareable(once) }).toEqual({ text, again: once });
      // The dashboard's own masking, which runs first, never leaves a credential for the shapes to find that they would then mask differently twice.
      expect({ text, again: maskShapes(redactPatterns(once)) }).toEqual({ text, again: once });
    }
    // The test means something only if a good share of the texts hold a credential.
    expect(changed).toBeGreaterThan(5000);
  });
});

describe("a text a hostile page or a hostile model writes", () => {
  test("cannot make the masking slow", () => {
    const size = 200_000;
    const hostile: [string, string][] = [
      ["private key headers with no end", "-----BEGIN PRIVATE KEY-----".repeat(size / 27)],
      ["private key headers and spaces", `-----BEGIN ${" ".repeat(size)}`], ["a private key body that never ends", `-----BEGIN PRIVATE KEY-----${"A".repeat(size)}`],
      ["header names with nothing after them", "authorization:".repeat(size / 14)], ["Authorization headers again and again", "Authorization: Bearer ".repeat(size / 22)],
      ["cookie names again and again", "cookie:".repeat(size / 7)], ["cookies with a name and no value", "Cookie: a=".repeat(size / 10)], ["a cookie of a hundred thousand parts", `Cookie: ${"a=;".repeat(size / 3)}`],
      ["key headers again and again", "x-api-key:".repeat(size / 10)], ["bearer again and again", "bearer ".repeat(size / 7)], ["a bearer token that never ends", `Bearer ${"a".repeat(size)}`],
      ["names again and again", "password".repeat(size / 8)], ["a name and equal signs", `password${"=".repeat(size)}`], ["a name and a quote that never closes", `password = "${"a".repeat(size)}`],
      ["quotes and names again and again", "password = '".repeat(size / 12)], ["a name and spaces", `password${" ".repeat(size)}x`], ["short names again and again", "pass".repeat(size / 4)],
      ["tokens again and again", "token: ".repeat(size / 7)], ["query keys again and again", "?token=".repeat(size / 7)], ["path parameters again and again", ";jsessionid=".repeat(size / 12)],
      ["a value that never ends", `?token=${"a".repeat(size)}`], ["service prefixes again and again", "sk-".repeat(size / 3)], ["a key that never ends", `AKIA${"A".repeat(size)}`],
      ["service prefixes and a long run", `ghp_${"a".repeat(size)}`], ["command flags again and again", "-u a:".repeat(size / 5)], ["a flag and a long run of letters", `-${"a".repeat(size)}`],
      ["user flags again and again", "--user=".repeat(size / 7)], ["password flags again and again", "--password=".repeat(size / 11)], ["a user name that never ends", `-u ${"a".repeat(size)}`], ["fences again and again", "```".repeat(size / 3)], ["a long run of one character", "a".repeat(size)],
    ];
    for (const [name, text] of hostile) {
      const started = performance.now();
      redactShareable(text);
      // A pattern that backtracked would take minutes here; the real cost is a few milliseconds.
      expect({ name, slow: performance.now() - started > 3000 }).toEqual({ name, slow: false });
    }
  });

  test("cannot make what a finding quotes slow or large", () => {
    const size = 200_000;
    const hostile: string[] = ['"'.repeat(size), `password = "${"a".repeat(size)}`, "password = 'x1'\n".repeat(size / 16), "a1".repeat(size / 2), `${"A".repeat(size)}=`, "\n".repeat(size), "x ".repeat(size / 2)];
    for (const text of hostile) {
      const started = performance.now();
      const quoted = quotedBy([text], { strict: true, lines: [text] });
      scrubber(quoted)(text.slice(0, 20_000));
      expect({ text: text.slice(0, 20), slow: performance.now() - started > 3000 }).toEqual({ text: text.slice(0, 20), slow: false });
      expect(quoted.values.length).toBeLessThanOrEqual(200);
      expect(quoted.lines.length).toBeLessThanOrEqual(40);
    }
  });
});
