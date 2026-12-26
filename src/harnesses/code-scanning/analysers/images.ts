import { RULES_FILE } from "./rules";

/*
 * The two analysis images, as the files of their build context. Kept as text here so that a built package and a
 * standalone executable carry them without copying anything. Every base image is pinned by digest and every download
 * checked against a SHA-256 written here (tests/harnesses/code-scanning/analysers.test.ts). The checksums are those
 * the publishers' release pages give for each file.
 */

const PYTHON = "python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2";
const JDK = "eclipse-temurin:21-jdk-noble@sha256:94b1944cddd1829ecf6adec6f7b0dd9eb8727320d91309cf053ee9429baf5630";

const OPENGREP_VERSION = "v2.2.0";
const OPENGREP_SHA256 = {
  amd64: "c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74",
  arm64: "135a399a546e555f386dec49fd66ccd4a569245d0e304b0109974c98d97470ca",
};
const GHIDRA_URL = "https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_12.2_build/ghidra_12.2_PUBLIC_20261016.zip";
const GHIDRA_SHA256 = "2c2cd776db3c1f6a097ba418922378ac3649cadd5e844a6f5f088ae628a7be67";

const lines = (...text: string[]) => `${text.join("\n")}\n`;

const STATIC: Record<string, string> = {
  Dockerfile: lines(
    `FROM ${PYTHON}`,
    "ARG TARGETARCH",
    "COPY --chmod=0644 fetch.py compact.py rules.yaml /opt/audit/",
    "RUN set -eu; \\",
    "    case \"$TARGETARCH\" in \\",
    `      amd64) file=opengrep_linux_x86; sha=${OPENGREP_SHA256.amd64} ;; \\`,
    `      arm64) file=opengrep_linux_aarch64; sha=${OPENGREP_SHA256.arm64} ;; \\`,
    "      *) echo \"unsupported architecture\" >&2; exit 1 ;; \\",
    "    esac; \\",
    `    python3 -I /opt/audit/fetch.py "https://github.com/opengrep/opengrep/releases/download/${OPENGREP_VERSION}/$file" "$sha" /usr/local/bin/opengrep; \\`,
    "    chmod 755 /usr/local/bin/opengrep",
    "ENV HOME=/tmp",
    "ENTRYPOINT [\"python3\", \"-I\", \"/opt/audit/compact.py\"]",
  ),
  "fetch.py": lines(
    "import hashlib, sys, urllib.request",
    "url, expected, target = sys.argv[1:4]",
    "with urllib.request.urlopen(url) as answer:",
    "    data = answer.read()",
    "if hashlib.sha256(data).hexdigest() != expected:",
    "    sys.exit('the downloaded file is not the recorded one')",
    "with open(target, 'wb') as out:",
    "    out.write(data)",
  ),
  // Only rule, path and line leave the container: no text of the audited folder is taken from the tool.
  "compact.py": lines(
    "import json, subprocess, sys",
    "done = subprocess.run(['opengrep', 'scan', '--config', '/opt/audit/rules.yaml', '--json', '--quiet', '--max-target-bytes', '256000',",
    "                       '--timeout', '30', '--exclude', '.git', '--exclude', 'node_modules', '/src'], capture_output=True, cwd='/tmp')",
    "try:",
    "    results = json.loads(done.stdout)['results']",
    "except Exception:",
    "    sys.exit(1)",
    "kept = [[r['check_id'].split('.')[-1], r['path'], r['start']['line']] for r in results]",
    "print(json.dumps({'results': kept[:800], 'total': len(kept)}))",
  ),
  "rules.yaml": RULES_FILE,
};

const BINARIES: Record<string, string> = {
  Dockerfile: lines(
    `FROM ${JDK} AS fetch`,
    `ADD --checksum=sha256:${GHIDRA_SHA256} ${GHIDRA_URL} /tmp/ghidra.zip`,
    "RUN set -eu; mkdir /tmp/unpacked; cd /tmp/unpacked; jar xf /tmp/ghidra.zip; \\",
    "    mv /tmp/unpacked/ghidra_* /opt/ghidra; \\",
    "    chmod 755 /opt/ghidra/support/analyzeHeadless /opt/ghidra/support/launch.sh; \\",
    "    find /opt/ghidra -path '*/os/linux_x86_64/*' -type f -exec chmod 755 {} +",
    `FROM ${JDK}`,
    "COPY --from=fetch /opt/ghidra /opt/ghidra",
    "COPY --chmod=0644 Leads.java /opt/scripts/",
    "COPY --chmod=0755 run.sh /opt/run.sh",
    "ENV HOME=/tmp JAVA_TOOL_OPTIONS=-Duser.home=/tmp",
    "ENTRYPOINT [\"/opt/run.sh\"]",
  ),
  "run.sh": lines(
    "#!/bin/sh",
    "set -e",
    "mkdir -p /tmp/project",
    "/opt/ghidra/support/analyzeHeadless /tmp/project audit -import \"$1\" -scriptPath /opt/scripts -postScript Leads.java /tmp/leads.json -deleteProject -analysisTimeoutPerFile 600 >/tmp/ghidra.log 2>&1",
    "cat /tmp/leads.json",
  ),
  "Leads.java": lines(
    "import com.google.gson.Gson;",
    "import ghidra.app.decompiler.DecompInterface;",
    "import ghidra.app.decompiler.DecompileResults;",
    "import ghidra.app.script.GhidraScript;",
    "import ghidra.program.model.listing.Data;",
    "import ghidra.program.model.listing.Function;",
    "import ghidra.program.model.symbol.Symbol;",
    "import java.io.FileWriter;",
    "import java.io.Writer;",
    "import java.util.*;",
    "",
    "public class Leads extends GhidraScript {",
    "  private static final Set<String> RISKY = new HashSet<>(Arrays.asList(\"strcpy\", \"strcat\", \"sprintf\", \"vsprintf\", \"gets\", \"scanf\", \"sscanf\",",
    "    \"system\", \"popen\", \"execl\", \"execlp\", \"execv\", \"execve\", \"execvp\", \"mktemp\", \"tmpnam\", \"WinExec\", \"ShellExecuteA\", \"ShellExecuteW\",",
    "    \"CreateProcessA\", \"CreateProcessW\", \"LoadLibraryA\", \"LoadLibraryW\", \"lstrcpyA\", \"lstrcpyW\"));",
    "",
    "  private static String cut(String text, int max) { return text.length() > max ? text.substring(0, max) : text; }",
    "",
    "  public void run() throws Exception {",
    "    Map<String, Object> out = new LinkedHashMap<>();",
    "    out.put(\"format\", currentProgram.getExecutableFormat() + \" \" + currentProgram.getLanguageID());",
    "    List<String> imports = new ArrayList<>();",
    "    for (Symbol symbol : currentProgram.getSymbolTable().getExternalSymbols()) { if (imports.size() >= 200) break; imports.add(cut(symbol.getName(), 120)); }",
    "    out.put(\"imports\", imports);",
    "    List<String> strings = new ArrayList<>();",
    "    for (Data data : currentProgram.getListing().getDefinedData(true)) {",
    "      if (strings.size() >= 80) break;",
    "      if (!data.hasStringValue()) continue;",
    "      String text = String.valueOf(data.getValue());",
    "      if (text.matches(\"(?is).*(https?://|passw|secret|token|key|%s|/bin/|cmd|\\\\.exe|select |insert ).*\")) strings.add(cut(text, 160));",
    "    }",
    "    out.put(\"strings\", strings);",
    "    List<Map<String, String>> calls = new ArrayList<>();",
    "    Map<String, Function> callers = new LinkedHashMap<>();",
    "    List<Function> functions = new ArrayList<>();",
    "    currentProgram.getFunctionManager().getFunctions(true).forEach(functions::add);",
    "    currentProgram.getFunctionManager().getExternalFunctions().forEach(functions::add);",
    "    Set<String> seen = new HashSet<>();",
    "    for (Function function : functions) {",
    "      String name = function.getName().replaceFirst(\"^_+\", \"\");",
    "      if (!RISKY.contains(name)) continue;",
    "      for (Function caller : function.getCallingFunctions(monitor)) {",
    "        if (calls.size() >= 100 || caller.isThunk() || !seen.add(name + \" \" + caller.getEntryPoint())) continue;",
    "        calls.add(Map.of(\"name\", name, \"from\", cut(caller.getName(), 120)));",
    "        if (callers.size() < 8) callers.put(caller.getEntryPoint().toString(), caller);",
    "      }",
    "    }",
    "    out.put(\"calls\", calls);",
    "    List<Map<String, String>> excerpts = new ArrayList<>();",
    "    DecompInterface decompiler = new DecompInterface();",
    "    decompiler.openProgram(currentProgram);",
    "    for (Function caller : callers.values()) {",
    "      DecompileResults result = decompiler.decompileFunction(caller, 60, monitor);",
    "      if (result.getDecompiledFunction() != null) excerpts.add(Map.of(\"name\", cut(caller.getName(), 120), \"code\", cut(result.getDecompiledFunction().getC(), 3000)));",
    "    }",
    "    decompiler.dispose();",
    "    out.put(\"excerpts\", excerpts);",
    "    try (Writer writer = new FileWriter(getScriptArgs()[0])) { new Gson().toJson(out, writer); }",
    "  }",
    "}",
  ),
};

export const IMAGE_FILES = { static: STATIC, binaries: BINARIES } as const;
/** Ghidra's release carries native programs for x86-64 Linux only. */
export const IMAGE_PLATFORM = { static: undefined, binaries: "linux/amd64" } as const;
