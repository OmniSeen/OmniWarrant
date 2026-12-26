import type { StaticRule } from "../../../shared/code-tools";

/*
 * The static analyser's rules, written for OmniWarrant and under its own licence (AGPL-3.0-only): no rule is taken from
 * a registry, whose licences restrict redistribution. A rule's id is its kind, then its language. Written as JSON,
 * which is also YAML.
 */

const JS = ["javascript", "typescript"];

function rule(kind: StaticRule, suffix: string, languages: string[], patterns: string[]) {
  return { id: `${kind}-${suffix}`, languages, severity: "WARNING", message: kind, "pattern-either": patterns.map(pattern => ({ pattern })) };
}

export const RULES = [
  rule("command", "js", JS, ["child_process.exec($X, ...)", "child_process.execSync($X, ...)", "require(\"child_process\").exec($X, ...)"]),
  rule("command", "py", ["python"], ["os.system($X)", "os.popen($X, ...)", "subprocess.$F(..., shell=True, ...)"]),
  rule("command", "php", ["php"], ["system($X)", "exec($X, ...)", "shell_exec($X)", "passthru($X)"]),
  rule("command", "java", ["java"], ["Runtime.getRuntime().exec($X, ...)"]),
  rule("command", "go", ["go"], ["exec.Command(\"sh\", \"-c\", $X)", "exec.Command(\"bash\", \"-c\", $X)"]),
  rule("eval", "js", JS, ["eval($X)", "new Function(..., $X)"]),
  rule("eval", "py", ["python"], ["eval($X, ...)", "exec($X, ...)"]),
  rule("eval", "php", ["php"], ["eval($X)"]),
  rule("sql", "js", JS, ["$DB.query($A + $B, ...)", "$DB.query(`...${$X}...`, ...)", "$DB.$queryRawUnsafe(...)"]),
  rule("sql", "py", ["python"], ["$C.execute($A + $B, ...)", "$C.execute($A % $B, ...)", "$C.execute(f\"...\", ...)"]),
  rule("sql", "java", ["java"], ["$S.executeQuery($A + $B)", "$S.executeUpdate($A + $B)"]),
  rule("html", "js", JS, ["$E.innerHTML = $X", "$E.outerHTML = $X", "document.write($X)"]),
  rule("deserialize", "py", ["python"], ["pickle.loads($X, ...)", "pickle.load($X, ...)", "yaml.load($X)"]),
  rule("deserialize", "php", ["php"], ["unserialize($X, ...)"]),
  rule("deserialize", "java", ["java"], ["(ObjectInputStream $S).readObject()"]),
  rule("tls", "js", JS, ["({..., rejectUnauthorized: false, ...})"]),
  rule("tls", "py", ["python"], ["requests.$F(..., verify=False, ...)"]),
  rule("tls", "go", ["go"], ["tls.Config{..., InsecureSkipVerify: true, ...}"]),
  rule("hash", "js", JS, ["crypto.createHash(\"md5\")", "crypto.createHash(\"sha1\")"]),
  rule("hash", "py", ["python"], ["hashlib.md5(...)", "hashlib.sha1(...)"]),
  rule("memory", "c", ["c", "cpp"], ["strcpy($D, $S)", "strcat($D, $S)", "sprintf($D, ...)", "gets($D)"]),
];

export const RULES_FILE = `${JSON.stringify({ rules: RULES }, null, 1)}\n`;
