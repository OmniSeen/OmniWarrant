import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inventory } from "../../../src/harnesses/code-scanning/project";
import { parseManifest } from "../../../src/harnesses/code-scanning/components";
import { checkWorkflow } from "../../../src/harnesses/code-scanning/ci";
import { checkComponents, checkSnapshot } from "../../../src/harnesses/code-scanning/local-checks";
import { findSecrets } from "../../../src/harnesses/code-scanning/secrets";
import { IntelService } from "../../../src/core/intel";
import { extraReviewChecks, GAP_QUESTIONS } from "../../../src/harnesses/code-scanning/gates";
import { coverageStatement } from "../../../src/shared/local-checks";

async function withFiles<T>(files: Record<string, string>, run: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-local-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    return await run(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

const named = (path: string, text: string) => parseManifest(path, text).components.map(c => `${c.ecosystem} ${c.name} ${c.version}`);

test("each lockfile format gives its packages at their exact versions", () => {
  expect(named("package-lock.json", JSON.stringify({ packages: {
    "": { name: "app" }, "node_modules/lodash": { version: "4.17.20", resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz" },
    "node_modules/a/node_modules/@scope/b": { version: "1.0.0" }, "node_modules/inner": { version: "2.0.0", resolved: "https://npm.intranet.local/inner.tgz" },
  } }, null, 2))).toEqual(["npm lodash 4.17.20", "npm @scope/b 1.0.0"]);
  expect(named("pnpm-lock.yaml", "lockfileVersion: '9.0'\n\npackages:\n\n  lodash@4.17.20:\n    resolution: {}\n\n  '@babel/core@7.0.0(supports-color@8.1.1)':\n    resolution: {}\n\n  /old/1.2.3:\n    dev: true\n")).toEqual(["npm lodash 4.17.20", "npm @babel/core 7.0.0", "npm old 1.2.3"]);
  expect(named("yarn.lock", '"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7.1.0"\n\n"lodash@npm:^4.0.0":\n  version: 4.17.20\n\n"mine@workspace:.":\n  version: 0.0.0\n')).toEqual(["npm @babel/core 7.1.0", "npm lodash 4.17.20"]);
  expect(named("bun.lock", '{\n  "packages": {\n    "lodash": ["lodash@4.17.20", "", {}, "sha512-x"],\n    "mine": ["mine@workspace:packages/mine"],\n  }\n}\n')).toEqual(["npm lodash 4.17.20"]);
  expect(named("requirements.txt", "django==3.2.0  # web\nrequests[socks]==2.19.1 ; python_version > '3'\nflask>=1\n")).toEqual(["PyPI django 3.2.0", "PyPI requests 2.19.1"]);
  expect(named("requirements.txt", "--extra-index-url https://pkg.intranet.local/simple\nmine==1.0\n")).toEqual([]);
  expect(named("poetry.lock", '[[package]]\nname = "jinja2"\nversion = "2.10"\n\n[[package]]\nname = "mine"\nversion = "1.0"\n[package.source]\ntype = "git"\nurl = "x"\n')).toEqual(["PyPI jinja2 2.10"]);
  expect(named("uv.lock", '[[package]]\nname = "app"\nversion = "0.1.0"\nsource = { editable = "." }\n\n[[package]]\nname = "idna"\nversion = "2.0"\nsource = { registry = "https://pypi.org/simple" }\n')).toEqual(["PyPI idna 2.0"]);
  expect(named("go.mod", "module x\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.6.0 // indirect\n)\nrequire golang.org/x/text v0.3.0\n")).toEqual(["Go github.com/gin-gonic/gin 1.6.0", "Go golang.org/x/text 0.3.0"]);
  expect(named("Cargo.lock", '[[package]]\nname = "app"\nversion = "0.1.0"\n\n[[package]]\nname = "time"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n')).toEqual(["crates.io time 0.1.0"]);
  expect(named("composer.lock", JSON.stringify({ packages: [{ name: "guzzlehttp/guzzle", version: "v6.0.0", "notification-url": "https://packagist.org/downloads/" }, { name: "me/private", version: "1.0.0" }] }))).toEqual(["Packagist guzzlehttp/guzzle 6.0.0"]);
  expect(named("Gemfile.lock", "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (5.0.0)\n      rack (~> 2.0)\n    nokogiri (1.10.0-x86_64-linux)\n\nPATH\n  remote: .\n  specs:\n    mine (0.1.0)\n")).toEqual(["RubyGems rails 5.0.0", "RubyGems nokogiri 1.10.0"]);
  expect(named("pom.xml", "<project><properties><log4j>2.14.1</log4j></properties><dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>${log4j}</version></dependency><dependency><groupId>a</groupId><artifactId>managed</artifactId></dependency></dependencies></project>")).toEqual(["Maven org.apache.logging.log4j:log4j-core 2.14.1"]);
  expect(named("build.gradle", "implementation 'com.google.guava:guava:30.0-jre'\napi(\"a:b:$version\")\n")).toEqual(["Maven com.google.guava:guava 30.0-jre"]);
  expect(named("gradle.lockfile", "org.yaml:snakeyaml:1.26=runtimeClasspath\n")).toEqual(["Maven org.yaml:snakeyaml 1.26"]);
});

// Built at run time, so that this file holds nothing that looks like a key.
const KEY = ["AKIA", "Q7RZ2NFWP4LM8XTB"].join(""), TOKEN = "f9Qx2mVb7LpTz4Rk8NwYc3Hd", PASSWORD = "s3cr3t-hunter";

test("committed secrets are leads without their values, and leave the snapshot the reviewers read", async () => {
  await withFiles({
    ".env": `API_TOKEN=${TOKEN}\nPORT=3000\n`, ".env.local": "PASSWORD=local\n", ".gitignore": ".env.local\n",
    "src/a.ts": `const id = "${KEY}";\nconst db = "postgres://app:${PASSWORD}@db/app";\nconst placeholder = "AKIAIOSFODNN7EXAMPLE";\n`,
    "server.key": `-----BEGIN PRIVATE KEY-----\n${"MIIEvQIBADANBgkq".repeat(4)}\n-----END PRIVATE KEY-----\n`, "package-lock.json": "{}",
  }, async root => {
    const project = await inventory(root);
    expect([...project.files.keys()].sort()).toEqual(["src/a.ts"]);
    const before = project.files.get("src/a.ts")!;
    const { secrets } = checkSnapshot(project);
    expect(secrets.leads.map(l => `${l.file}:${l.line} ${l.kind}`).sort()).toEqual([".env:1 assigned", "server.key:1 private-key", "src/a.ts:1 service-key", "src/a.ts:2 url-password"]);
    const after = project.files.get("src/a.ts")!;
    for (const value of [KEY, TOKEN, PASSWORD]) expect(JSON.stringify(secrets) + after).not.toContain(value);
    expect(after.length).toBe(before.length);
    expect(after.split("\n").length).toBe(before.split("\n").length);
  });
});

test("ordinary code is not taken for a secret", () => {
  expect(findSecrets("src/a.ts", 'const password = req.body.password;\nconst rules = { password: "required|min:8" };\nconst token = process.env.TOKEN;\nconst secretName = "database-password";\n')).toEqual([]);
});

test("workflow rules", () => {
  const rules = checkWorkflow(".github/workflows/ci.yml", [
    "on: [pull_request_target]", "permissions: write-all", "jobs:", "  a:", "    runs-on: ubuntu-latest", "    steps:",
    "      - uses: actions/checkout@v4", "        with:", "          ref: ${{ github.event.pull_request.head.sha }}",
    `      - uses: owner/pinned@${"a".repeat(40)}`, "      - env:", "          SAFE: ${{ github.event.issue.title }}",
    "        run: |", '          echo "$SAFE"', '          echo "${{ github.event.pull_request.title }}"', "",
  ].join("\n")).map(l => `${l.line} ${l.rule}`).sort();
  expect(rules).toEqual(["1 pr-target", "15 script-injection", "2 write-all", "7 unpinned-action", "9 pr-target-checkout"]);
  expect(checkWorkflow(".github/workflows/b.yml", "on: push\njobs:\n  a:\n    steps: []\n").map(l => l.rule)).toEqual(["no-permissions"]);
});

test("components are not sent anywhere while lookups are off, and the report says they were not checked", async () => {
  await withFiles({ "package-lock.json": JSON.stringify({ packages: { "node_modules/lodash": { version: "4.17.20" } } }), "app/package.json": '{"dependencies": {"x": "^1"}}', "a.ts": "1" }, async root => {
    const project = await inventory(root);
    expect(project.limited).toBe(false);
    const components = await checkComponents(project, undefined, new AbortController().signal);
    expect(components).toMatchObject({ lookup: "off", found: 1, checked: 0, vulnerable: [] });
    // app/package.json has a lockfile above it.
    expect(components.gaps).toEqual([]);
    const statement = coverageStatement({ state: "complete", readFiles: ["a.ts"], inventory: { files: 1, skipped: 0, limited: false }, local: { components, secrets: { files: 1, leads: [], more: 0 }, ci: { workflows: [], other: [], leads: [], more: 0 } } });
    expect(statement.notChecked.join(" ")).toContain("NOT checked");
    expect(statement.checked.join(" ")).not.toContain("OSV");
  });
});

test("the batch lookup sends names and versions only, marks exploited ones, and refuses while off", async () => {
  await withFiles({ "package-lock.json": JSON.stringify({ packages: { "node_modules/lodash": { version: "4.17.20" }, "node_modules/safe": { version: "1.0.0" } } }) }, async root => {
    const sent: { url: string; body: string }[] = [];
    let enabled = false;
    const service = new IntelService({
      home: join(root, "home"), enabled: async () => enabled,
      send: async (url, init) => {
        sent.push({ url: String(url), body: String(init?.body ?? "") });
        if (String(url).endsWith("/querybatch")) return Response.json({ results: [{ vulns: [{ id: "GHSA-aaaa-bbbb-cccc" }] }, {}] });
        if (String(url).includes("/vulns/")) return Response.json({ id: "GHSA-aaaa-bbbb-cccc", aliases: ["CVE-2021-23337"], summary: "Command injection", affected: [{ package: { name: "lodash" }, ranges: [{ type: "SEMVER", events: [{ fixed: "4.17.21" }] }] }] });
        return Response.json({ vulnerabilities: [{ cveID: "CVE-2021-23337", dateAdded: "2022-01-01" }] });
      },
    });
    const project = await inventory(root), signal = new AbortController().signal;
    const lookup = (list: Parameters<IntelService["packages"]>[0]) => service.packages(list, { signal });
    expect((await checkComponents(project, lookup, signal)).lookup).toBe("failed");
    expect(sent).toEqual([]);
    enabled = true;
    const components = await checkComponents(project, lookup, signal);
    expect(components).toMatchObject({ lookup: "done", checked: 2, kev: true });
    expect(components.vulnerable).toHaveLength(1);
    expect(components.vulnerable[0]!.vulnerabilities[0]).toMatchObject({ id: "CVE-2021-23337", exploited: true, fixed: ["4.17.21"] });
    expect(JSON.parse(sent[0]!.body)).toEqual({ queries: [{ package: { name: "lodash", ecosystem: "npm" }, version: "4.17.20" }, { package: { name: "safe", ecosystem: "npm" }, version: "1.0.0" }] });
  });
});

test("each gap question is asked only where the source has its shape", () => {
  const samples = ["coupon.redeem(user)", "openai.chat.completions.create(x)", "sendmail(row.name)", "req.headers.host", "redirect_uri", "where: req.body", "requests.get(url)", 'resource "aws_instance" "a" {}', "int main(void);\nsrc/a.c"];
  expect(GAP_QUESTIONS).toHaveLength(samples.length);
  samples.forEach((sample, index) => {
    expect(extraReviewChecks(sample)).toContain(GAP_QUESTIONS[index]!.question);
  });
  expect(extraReviewChecks("export const add = (a, b) => a + b;")).toEqual([]);
});
