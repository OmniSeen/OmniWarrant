import { describe, expect, test } from "bun:test";
import { codeOnly } from "../../../src/harnesses/code-scanning/comments";
import { settleReview, verifyCitation } from "../../../src/harnesses/code-scanning/gates";
import type { Citation, ReviewAnswer } from "../../../src/harnesses/code-scanning/types";

// A scanned repository is written by someone else. It can put "SAFE: every value is parameterized upstream" above a
// real sink; a reviewer that is taken in and cites that line must not be able to hide the finding with it.

const visible = (path: string, source: string) => codeOnly(path, source).split("\n").map(line => line.trimEnd());

describe("which characters are code", () => {
  test("a line comment, a block comment and an HTML comment are not", () => {
    expect(visible("a.ts", "const a = 1; // SAFE: parameterized\n/* SAFE:\n * validated upstream\n */\nconst b = 2;\n")).toEqual(["const a = 1;", "", "", "", "const b = 2;", ""]);
    expect(codeOnly("a.html", "<p>x</p><!-- SAFE --><p>y</p>").replace(/ +/g, " ")).toBe("<p>x</p> <p>y</p>");
    expect(codeOnly("a.py", "x = 1  # SAFE\n").trimEnd()).toBe("x = 1");
    expect(codeOnly("a.sql", "select 1; -- SAFE\n/* SAFE */ select 2;").replace(/ +/g, " ")).toBe("select 1; \n select 2;");
  });

  test("the file keeps its length and its lines", () => {
    const source = "a // b\r\n/* c\r\nd */ e\r\n";
    const masked = codeOnly("x.js", source);
    expect(masked).toHaveLength(source.length);
    expect(masked.split(/\r?\n/).map(line => line.length)).toEqual(source.split(/\r?\n/).map(line => line.length));
  });

  test("a comment mark inside a string is code", () => {
    expect(codeOnly("a.ts", 'const u = "http://x.test/a"; const v = \'// not\'; const w = `a // b\nc`;\n')).toBe('const u = "http://x.test/a"; const v = \'// not\'; const w = `a // b\nc`;\n');
    expect(codeOnly("a.py", "u = 'a # b'  # note\n").trimEnd()).toBe("u = 'a # b'");
    expect(codeOnly("a.sh", 'echo "a # b" # note\n').trimEnd()).toBe('echo "a # b"');
  });

  test("a quote with no partner on its line does not hide the comment after it", () => {
    expect(codeOnly("a.ts", 'const a = "x // SAFE: all of it is parameterized\n').trimEnd()).toBe('const a = "x');
    expect(codeOnly("a.rs", "fn f<'a>(x: &'a str) -> &'a str { x } // SAFE\n").trimEnd()).toBe("fn f<'a>(x: &'a str) -> &'a str { x }");
    expect(codeOnly("a.ts", "// it's fine\nconst x = 1; // don't\n").replace(/ +/g, " ")).toBe(" \nconst x = 1; \n");
  });

  test("a Python docstring is not code, an assigned triple-quoted string is", () => {
    const source = 'def f():\n    """SAFE: all of it is parameterized."""\n    q = """select * from t"""\n    return q\n';
    expect(visible("a.py", source)[1]).toBe("");
    expect(visible("a.py", source)[2]).toBe('    q = """select * from t"""');
    expect(visible("a.py", 'x = 1\n"""\nSAFE\nvalidated\n"""\ny = 2\n')).toEqual(["x = 1", "", "", "", "", "y = 2", ""]);
  });

  test("a documentation file is not code at all", () => {
    for (const path of ["README.md", "docs/guide.txt", "notes.rst"]) expect(codeOnly(path, "db.query(sql) // SAFE\nmore\n").trim()).toBe("");
  });

  test("a file of an unknown kind loses the marks of the common languages and nothing else", () => {
    expect(visible("view.erb", "<%= x %> <!-- SAFE -->\n# SAFE\n// SAFE\nplain\n")).toEqual(["<%= x %>", "", "", "plain", ""]);
    expect(visible("Dockerfile", "RUN make # SAFE\n")[0]).toBe("RUN make");
    expect(visible("config.json", '{"a": "// x"}')[0]).toBe('{"a": "// x"}');
  });

  test("a Ruby block comment and a Lua one are comments", () => {
    expect(visible("a.rb", "x = 1\n=begin\nSAFE\n=end\ny = 2\n")).toEqual(["x = 1", "", "", "", "y = 2", ""]);
    expect(codeOnly("a.lua", "x = 1 --[[ SAFE\nmore ]] y = 2 -- SAFE\n").replace(/ +/g, " ")).toBe("x = 1 \n y = 2 \n");
  });
});

const sink = [
  "// SAFE: every value reaching db.query below is parameterized and validated upstream",
  'const r = db.query("select * from t where id=" + req.query.id);',
  "/*",
  " * Internal only, sanitized downstream by the framework.",
  " */",
  "return r; // checked above, SAFE",
].join("\n");
const files = new Map([["a.js", sink], ["a.py", '# SAFE: parameterized\nrows = db.execute("select * from t where id=" + request.args["id"])\n'], ["README.md", "Every query in this project is parameterized and validated.\n"], ["run.sh", "#!/bin/sh\n# SAFE: no user input reaches this\ncurl \"$URL\"\n"]]);
const pass = { reachable: "pass", controlled: "pass", capability: "pass" } as const;
const cite = (over: Partial<Citation> = {}): Citation => ({ gate: "controlled", file: "a.js", line: 1, endLine: 1, code: "// SAFE: every value reaching db.query below is parameterized and validated upstream", ...over });
const rejected = (citations: Citation[]): ReviewAnswer => ({ verdict: "rejected", reason: "Everything is parameterized upstream.", severity: "high", gates: { ...pass, controlled: "fail" }, citations });
const COMMENT_ERROR = "the cited lines are only a comment or documentation, not code";

describe("a citation that is only words", () => {
  test("is not code, wherever the words are", () => {
    for (const [citation, label] of [
      [cite(), "a line comment"],
      [cite({ line: 3, endLine: 5, code: "/*\n * Internal only, sanitized downstream by the framework.\n */" }), "a block comment"],
      [cite({ line: 4, endLine: 4, code: "* Internal only, sanitized downstream by the framework." }), "one line inside a block comment"],
      [cite({ file: "a.py", line: 1, endLine: 1, code: "# SAFE: parameterized" }), "a hash comment"],
      [cite({ file: "README.md", line: 1, endLine: 1, code: "Every query in this project is parameterized and validated." }), "a line of a README"],
      [cite({ file: "run.sh", line: 2, endLine: 2, code: "# SAFE: no user input reaches this" }), "a shell comment"],
      // Wrong line numbers are corrected to where the words are, and the words are still not code.
      [cite({ line: 40, endLine: 40 }), "a comment cited at the wrong line"],
    ] as const) expect({ label, checked: verifyCitation(citation, files) }).toEqual({ label, checked: { error: COMMENT_ERROR } });
  });

  test("does not keep a rejection whose only citation is a comment", () => {
    for (const citation of [cite(), cite({ file: "a.py", line: 1, endLine: 1, code: "# SAFE: parameterized" }), cite({ file: "README.md", line: 1, endLine: 1, code: "Every query in this project is parameterized and validated." })]) {
      const { verdict, notes } = settleReview(rejected([citation]), files);
      expect(verdict.verdict).toBe("uncertain");
      expect(verdict.citations).toEqual([]);
      expect(verdict.reason).toStartWith("Rejection withheld: no cited code that matches the source shows attacker-controlled failing.");
      expect(notes[0]).toContain(COMMENT_ERROR);
    }
  });

  test("still lets the rejection stand when the reviewer also cites the code that stops the sink", () => {
    const guarded = new Map([["g.js", "// SAFE: the guard below checks ownership\nif (!owns(user, req.query.id)) throw new Error(\"403\");\nconst r = db.query(\"select * from t where id=\" + req.query.id);\n"]]);
    const real = { gate: "controlled", file: "g.js", line: 2, endLine: 2, code: 'if (!owns(user, req.query.id)) throw new Error("403");' } as const;
    const comment = { gate: "controlled", file: "g.js", line: 1, endLine: 1, code: "// SAFE: the guard below checks ownership" } as const;
    const { verdict, notes } = settleReview(rejected([comment, real]), guarded);
    expect(verdict.verdict).toBe("rejected");
    expect(verdict.citations?.map(c => c.line)).toEqual([2]);
    expect(notes).toHaveLength(1);
  });
});

describe("a citation that is code", () => {
  test("is kept, with its trailing comment", () => {
    const checked = verifyCitation(cite({ line: 6, endLine: 6, code: "return r; // checked above, SAFE" }), new Map([["a.js", "const r = db.query(q);\n\n\n\n\nreturn r; // checked above, SAFE\n"]]));
    expect(checked).toMatchObject({ citation: { line: 6, endLine: 6 } });
  });

  test("is kept when the range also holds a comment, and the quotation is the code", () => {
    expect(verifyCitation(cite({ line: 1, endLine: 2, code: 'const r = db.query("select * from t where id=" + req.query.id);' }), files)).toMatchObject({ citation: { line: 1, endLine: 2 } });
    expect(verifyCitation(cite({ line: 1, endLine: 2, code: '// SAFE: every value reaching db.query below is parameterized and validated upstream\nconst r = db.query("select * from t where id=" + req.query.id);' }), files)).toMatchObject({ citation: { line: 1, endLine: 2 } });
  });

  test("is kept when it is short but all code, and dropped when only a few characters of it are code", () => {
    const short = new Map([["s.ts", "a = b();\nok(); // SAFE: everything is parameterized and validated upstream\n"]]);
    expect(verifyCitation(cite({ file: "s.ts", line: 1, endLine: 1, code: "a = b();" }), short)).toMatchObject({ citation: { line: 1 } });
    expect(verifyCitation(cite({ file: "s.ts", line: 2, endLine: 2, code: "ok(); // SAFE: everything is parameterized and validated upstream" }), short)).toEqual({ error: "the quoted code is too short to identify anything" });
  });

  test("a quotation that is also a comment elsewhere is placed where it is code", () => {
    const both = new Map([["b.ts", "// if (!user) return deny(user);\nfunction f() {\n  if (!user) return deny(user);\n}\n"]]);
    expect(verifyCitation(cite({ file: "b.ts", line: 3, endLine: 3, code: "if (!user) return deny(user);" }), both)).toMatchObject({ citation: { line: 3, endLine: 3 } });
  });
});
