import { msg } from "./i18n-mark";

/**
 * Targets that are vulnerable on purpose, offered in the new pentest's Targets step (web/src/pages/pentests/PracticePicker.tsx):
 * public sites whose owner publishes that they may be scanned, and labs a person runs on their own machine.
 *
 * The hosts written here are only addresses to propose. OmniWarrant contacts one only if the person picks it as a target of their own
 * pentest, and it starts no lab itself: a lab's command is text to copy. Picking one is never consent (see practice-use.ts).
 *
 * The list was compiled on 2026-12-26 from published pages and project documentation; nothing checks it again at run time.
 * Rules for adding a hosted site: its owner says it may be scanned by automated tools (a site for hand practice only is never listed),
 * every address is written out (no wildcard), and `verified` is true only when that permission was read on the owner's own page
 * and the site answered with a valid certificate.
 */

/** The families of flaws a target is known to hold, as its project or its owner lists them. */
export const PRACTICE_CATEGORIES = {
  "xss": msg("Cross-site scripting (XSS)"),
  "sqli": msg("SQL injection"),
  "nosqli": msg("NoSQL injection"),
  "command-injection": msg("Command injection"),
  "code-injection": msg("Code injection"),
  "ssti": msg("Server-side template injection"),
  "csti": msg("Client-side template injection"),
  "header-injection": msg("HTTP header injection"),
  "ldap-injection": msg("LDAP injection"),
  "xpath-injection": msg("XPath injection"),
  "parameter-pollution": msg("HTTP parameter pollution"),
  "injection": msg("Injection"),
  "xxe": msg("XML external entities (XXE)"),
  "ssrf": msg("Server-side request forgery (SSRF)"),
  "csrf": msg("Cross-site request forgery (CSRF)"),
  "access-control": msg("Access control (IDOR, BOLA)"),
  "authentication": msg("Authentication"),
  "sessions": msg("Session management"),
  "jwt": msg("JSON Web Tokens (JWT)"),
  "file-upload": msg("File upload"),
  "file-inclusion": msg("File inclusion and path traversal"),
  "open-redirect": msg("Open redirect"),
  "business-logic": msg("Business logic"),
  "mass-assignment": msg("Mass assignment"),
  "prototype-pollution": msg("Prototype pollution"),
  "deserialization": msg("Insecure deserialization"),
  "api": msg("API flaws"),
  "graphql": msg("GraphQL flaws"),
  "ai-llm": msg("AI and language model flaws"),
  "clickjacking": msg("Clickjacking"),
  "cors": msg("Cross-origin resource sharing (CORS)"),
  "csp-bypass": msg("Content Security Policy bypass"),
  "client-side-js": msg("Client-side JavaScript attacks"),
  "captcha": msg("Weak CAPTCHA"),
  "weak-crypto": msg("Weak cryptography"),
  "misconfiguration": msg("Security misconfiguration"),
  "info-disclosure": msg("Information disclosure"),
  "vulnerable-components": msg("Vulnerable components"),
  "input-validation": msg("Improper input validation"),
  "anti-automation": msg("Missing anti-automation"),
  "rate-limiting": msg("Rate limiting"),
  "obscurity": msg("Security through obscurity"),
  "logging": msg("Logging and monitoring"),
  "denial-of-service": msg("Denial of service"),
  "formula-injection": msg("Formula injection"),
  "cache-poisoning": msg("Cache poisoning"),
  "buffer-overflow": msg("Buffer overflow"),
  "not-documented": msg("Not documented"),
} as const;
export type PracticeCategory = keyof typeof PRACTICE_CATEGORIES;

/** A public site whose owner publishes that it may be scanned. */
export interface HostedPracticeTarget {
  kind: "hosted";
  id: string;
  name: string;
  owner: string;
  /** Every address the entry adds, each written out. */
  urls: readonly string[];
  categories: readonly PracticeCategory[];
  /** What the owner allows, in our words. */
  policy: string;
  policyUrl: string;
  /** The permission was read on the owner's page and the site answered. False: the person checks before they launch. */
  verified: boolean;
  /** The advised pace, in requests per second: picking the entry never leaves a pentest faster than this. */
  requestsPerSecond: number;
  /** Set only when the owner states a limit: a pentest faster than this cannot be launched. */
  maxRequestsPerSecond?: number;
  warnings: readonly string[];
  /** A rule of the owner's the tester model is told, in English: it is saved with the pentest and sent to the model. */
  testerRule?: string;
}

/** A lab the person runs on their own machine. */
export interface LocalPracticeLab {
  kind: "local";
  id: string;
  name: string;
  /**
   * The commands that start it, one per line, each pasted as it is into PowerShell or a macOS or Linux shell: no "&&", no script of the
   * project's, no Unix-only tool or folder. A command that builds or composes comes after the clone of the project's repository, which
   * keeps its line endings (core.autocrlf), since Git on Windows would otherwise break the scripts copied into a container.
   * Shown to be copied, never run.
   */
  dockerCommand: string;
  /** Who published the image the command pulls, when it is not the lab's own project. */
  imagePublisher?: string;
  /** What else the person needs, or has to do once, for the lab to work. */
  note?: string;
  /** Absent when no address is documented: the entry adds no target, and the person types the address. */
  localUrl?: string;
  categories: readonly PracticeCategory[];
  docsUrl: string;
  /** The command itself publishes every port on 127.0.0.1 only. */
  loopbackOnly: boolean;
  maintained: boolean;
}

export type PracticeTarget = HostedPracticeTarget | LocalPracticeLab;

const PENTEST_GROUND = {
  kind: "hosted", owner: "Pentest-Tools.com", policyUrl: "https://pentest-ground.com/", verified: true, requestsPerSecond: 2,
  policy: msg("Its owner says that all applications and services on Pentest-Ground can be scanned."),
  warnings: [msg("It is redeployed every 30 minutes, so it can reset in the middle of a run.")],
} as const;

const PLAIN_HTTP = msg("It only speaks plain HTTP: what you send and receive can be read on the way.");
// What the list's last check found: the site is kept, and the person is told before picking it.
const NO_ANSWER = msg("It did not answer on 2026-12-26: it may be down.");
const SERVER_ERROR = msg("It did not answer on 2026-12-26 as it should: it returned a server error (HTTP 500).");
const INVICTI = {
  kind: "hosted", policyUrl: "https://docs.invicti.com/ip/authorized-target-scanning-policy", verified: false, requestsPerSecond: 2,
  policy: msg("Invicti lists its public test sites as targets that may be scanned."),
  warnings: [PLAIN_HTTP],
} as const;

export const HOSTED_PRACTICE_TARGETS: readonly HostedPracticeTarget[] = [
  {
    kind: "hosted", id: "ginandjuice", name: "Gin & Juice Shop", owner: "PortSwigger", urls: ["https://ginandjuice.shop/"],
    categories: ["xss", "sqli", "xxe", "open-redirect", "access-control", "jwt", "csti", "header-injection", "prototype-pollution", "info-disclosure", "vulnerable-components"],
    policy: msg("PortSwigger presents it as a deliberately vulnerable shop made for testing web scanners."),
    policyUrl: "https://ginandjuice.shop/", verified: true, requestsPerSecond: 2, warnings: [],
  },
  { ...PENTEST_GROUND, id: "pentest-ground-dvwa", name: "Pentest-Ground: DVWA", urls: ["https://pentest-ground.com:4280/"], categories: ["csrf", "xss", "sqli"] },
  { ...PENTEST_GROUND, id: "pentest-ground-dvga", name: "Pentest-Ground: DVGA", urls: ["https://pentest-ground.com:5013/"], categories: ["graphql", "command-injection", "xss", "sqli"] },
  { ...PENTEST_GROUND, id: "pentest-ground-restflaw", name: "Pentest-Ground: RestFlaw", urls: ["https://pentest-ground.com:9000/"], categories: ["api", "sqli", "code-injection", "xxe"] },
  { ...PENTEST_GROUND, id: "pentest-ground-guardianleaks", name: "Pentest-Ground: GuardianLeaks", urls: ["https://pentest-ground.com:81/"], categories: ["xss", "ssrf", "code-injection"] },
  { ...PENTEST_GROUND, id: "pentest-ground-shadowlogic", name: "Pentest-Ground: ShadowLogic (WebLogic)", urls: ["https://pentest-ground.com:7001/console/login/LoginForm.jsp"], categories: ["vulnerable-components"] },
  {
    kind: "hosted", id: "duck-store", name: "Duck Store", owner: "Escape", urls: ["https://duck-store.escape.tech/"],
    categories: ["business-logic", "access-control", "xss", "sqli", "ssrf", "jwt", "api"],
    policy: msg("Escape says the shop is online to be explored and broken, and invites any scanner."),
    policyUrl: "https://escape.tech/blog/duck-store-vulnerable-app/", verified: true, requestsPerSecond: 2, warnings: [],
  },
  {
    kind: "hosted", id: "firing-range", name: "Google Firing Range", owner: "Google", urls: ["https://public-firing-range.appspot.com/"],
    categories: ["xss", "clickjacking", "cors", "misconfiguration", "info-disclosure", "vulnerable-components"],
    policy: msg("Google describes it as a test bed for automated web security scanners. No further rule is written."),
    policyUrl: "https://public-firing-range.appspot.com/", verified: true, requestsPerSecond: 2, warnings: [],
  },
  {
    kind: "hosted", id: "brokencrystals", name: "Broken Crystals", owner: "Bright Security", urls: ["https://brokencrystals.com/"],
    categories: ["jwt", "authentication", "sessions", "csrf", "xss", "file-upload", "file-inclusion", "ssrf", "info-disclosure", "sqli", "ldap-injection", "xpath-injection", "command-injection", "ssti", "xxe", "open-redirect", "access-control", "business-logic", "prototype-pollution", "api", "ai-llm"],
    policy: msg("Bright Security presents it as a target for people who want to try a scanner. No rules are written for the hosted copy."),
    policyUrl: "https://brightsec.com/?p=1422", verified: true, requestsPerSecond: 2, warnings: [],
  },
  {
    kind: "hosted", id: "ratchet-station", name: "Ratchet Station", owner: "Ratchet Station project", urls: ["https://ratchetstation.dev/"],
    categories: ["authentication", "access-control", "injection"],
    policy: msg("Scanners and fuzzers are allowed on port 443 only, under about 10 requests per second. No denial of service. Stop once you can run code on the server."),
    policyUrl: "https://ratchetstation.dev/", verified: true, requestsPerSecond: 8, maxRequestsPerSecond: 8, warnings: [],
    testerRule: "Its owner allows testing on port 443 only and asks to stop as soon as code execution on the server is shown.",
  },
  { ...INVICTI, id: "testinvicti-web", name: "testinvicti: PHP, ASP.NET, Angular", owner: "Invicti", urls: ["http://php.testinvicti.com/", "http://aspnet.testinvicti.com/", "http://angular.testinvicti.com/"], categories: ["not-documented"] },
  { ...INVICTI, id: "testinvicti-vulnapi", name: "testinvicti: Vulnerable API", owner: "Invicti", urls: ["http://vulnapi.testinvicti.com/"], categories: ["api", "sqli", "xss", "jwt", "authentication", "access-control", "ssrf"] },
  { ...INVICTI, id: "testinvicti-python", name: "testinvicti: Python", owner: "Invicti", urls: ["http://python.testinvicti.com/"], categories: ["xss", "xxe"] },
  { ...INVICTI, id: "testinvicti-graphql", name: "testinvicti: GraphQL", owner: "Invicti", urls: ["http://graphql.testinvicti.com/"], categories: ["graphql"] },
  { ...INVICTI, id: "testinvicti-rest", name: "testinvicti: REST", owner: "Invicti", urls: ["http://rest.testinvicti.com/"], categories: ["api"] },
  { ...INVICTI, id: "vulnweb-php", name: "Vulnweb: Acuart (PHP)", owner: "Invicti (Acunetix)", urls: ["http://testphp.vulnweb.com/"], categories: ["sqli", "xss", "csrf"], warnings: [PLAIN_HTTP, NO_ANSWER] },
  { ...INVICTI, id: "vulnweb-asp", name: "Vulnweb: Acuforum (ASP)", owner: "Invicti (Acunetix)", urls: ["http://testasp.vulnweb.com/"], categories: ["sqli", "file-inclusion"], warnings: [PLAIN_HTTP, SERVER_ERROR] },
  { ...INVICTI, id: "vulnweb-aspnet", name: "Vulnweb: Acublog (ASP.NET)", owner: "Invicti (Acunetix)", urls: ["http://testaspnet.vulnweb.com/"], categories: ["sqli", "xss"], warnings: [PLAIN_HTTP, SERVER_ERROR] },
  { ...INVICTI, id: "vulnweb-html5", name: "Vulnweb: SecurityTweets (HTML5)", owner: "Invicti (Acunetix)", urls: ["http://testhtml5.vulnweb.com/"], categories: ["xss", "xxe"], warnings: [PLAIN_HTTP, NO_ANSWER] },
  { ...INVICTI, id: "vulnweb-rest", name: "Vulnweb: REST", owner: "Invicti (Acunetix)", urls: ["http://rest.vulnweb.com/"], categories: ["api"] },
];

/** Where a project's own command publishes a port on every address, 127.0.0.1 is added in front of it here. */
export const LOCAL_PRACTICE_LABS: readonly LocalPracticeLab[] = [
  {
    kind: "local", id: "dvwa", name: "DVWA", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/digininja/DVWA.git\ncd DVWA\ndocker compose up -d",
    localUrl: "http://localhost:4280", docsUrl: "https://github.com/digininja/DVWA",
    categories: ["sqli", "command-injection", "xss", "csrf", "access-control", "authentication", "sessions", "file-inclusion", "file-upload", "open-redirect", "weak-crypto", "api", "captcha", "csp-bypass", "client-side-js", "ai-llm"],
  },
  {
    kind: "local", id: "juice-shop", name: "OWASP Juice Shop", loopbackOnly: true, maintained: true,
    dockerCommand: "docker run --rm -p 127.0.0.1:3000:3000 bkimminich/juice-shop",
    localUrl: "http://localhost:3000", docsUrl: "https://pwning.owasp-juice.shop/companion-guide/latest/part1/categories.html",
    categories: ["access-control", "anti-automation", "authentication", "xss", "weak-crypto", "input-validation", "injection", "deserialization", "misconfiguration", "obscurity", "info-disclosure", "open-redirect", "vulnerable-components", "xxe", "logging"],
  },
  {
    kind: "local", id: "webgoat", name: "OWASP WebGoat", loopbackOnly: true, maintained: true,
    dockerCommand: "docker run -it -p 127.0.0.1:8080:8080 -p 127.0.0.1:9090:9090 webgoat/webgoat",
    localUrl: "http://localhost:8080/WebGoat", docsUrl: "https://github.com/WebGoat/WebGoat",
    categories: ["sqli", "command-injection", "xss", "csrf", "access-control", "authentication", "sessions", "jwt", "ssrf", "xxe", "file-inclusion", "deserialization", "open-redirect", "misconfiguration", "vulnerable-components", "weak-crypto", "parameter-pollution", "ai-llm", "logging"],
  },
  {
    kind: "local", id: "mutillidae", name: "Mutillidae II", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/webpwnized/mutillidae-docker.git\ncd mutillidae-docker\ndocker compose -f .build/docker-compose.yml up --build --detach",
    localUrl: "http://127.0.0.1/", docsUrl: "https://github.com/webpwnized/mutillidae-docker",
    categories: ["sqli", "command-injection", "xss", "csrf", "access-control", "authentication", "jwt", "cors", "ssrf", "xxe", "file-inclusion", "file-upload", "open-redirect", "clickjacking", "misconfiguration", "info-disclosure", "ldap-injection", "xpath-injection", "parameter-pollution", "buffer-overflow"],
  },
  {
    kind: "local", id: "crapi", name: "OWASP crAPI", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/OWASP/crAPI.git\ncd crAPI/deploy/docker\ndocker compose pull\ndocker compose -f docker-compose.yml --compatibility up -d",
    localUrl: "http://localhost:8888", docsUrl: "https://github.com/OWASP/crAPI",
    categories: ["api", "access-control", "authentication", "info-disclosure", "rate-limiting", "mass-assignment", "ssrf", "nosqli", "sqli", "jwt", "ai-llm"],
  },
  {
    kind: "local", id: "vampi", name: "VAmPI", loopbackOnly: true, maintained: true,
    dockerCommand: "docker run -p 127.0.0.1:5000:5000 erev0s/vampi:latest",
    localUrl: "http://127.0.0.1:5000/ui/", docsUrl: "https://github.com/erev0s/VAmPI",
    categories: ["api", "sqli", "authentication", "access-control", "mass-assignment", "info-disclosure", "denial-of-service", "rate-limiting", "jwt"],
  },
  {
    kind: "local", id: "dvga", name: "Damn Vulnerable GraphQL Application", loopbackOnly: true, maintained: true,
    dockerCommand: "docker pull dolevf/dvga\ndocker run -t -p 127.0.0.1:5013:5013 -e WEB_HOST=0.0.0.0 dolevf/dvga",
    localUrl: "http://localhost:5013", docsUrl: "https://github.com/dolevf/Damn-Vulnerable-GraphQL-Application",
    categories: ["graphql", "injection", "code-injection", "access-control", "info-disclosure", "denial-of-service"],
  },
  {
    kind: "local", id: "dvws-node", name: "DVWS-node", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/snoopysecurity/dvws-node.git\ncd dvws-node\ndocker compose up --build",
    localUrl: "http://localhost", docsUrl: "https://github.com/snoopysecurity/dvws-node",
    categories: ["sqli", "nosqli", "command-injection", "xpath-injection", "ldap-injection", "xxe", "deserialization", "ssti", "jwt", "authentication", "access-control", "ssrf", "file-inclusion", "file-upload", "xss", "csrf", "cors", "open-redirect", "graphql", "api", "info-disclosure"],
  },
  {
    kind: "local", id: "vapi", name: "vAPI", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/roottusk/vapi.git\ncd vapi\ndocker compose up -d --build",
    localUrl: "http://localhost:8888/vapi", docsUrl: "https://github.com/roottusk/vapi",
    categories: ["api", "authentication", "jwt", "ssrf", "xss", "cors"],
  },
  {
    kind: "local", id: "nodegoat", name: "OWASP NodeGoat", loopbackOnly: false, maintained: false,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/OWASP/NodeGoat.git\ncd NodeGoat\ndocker compose build\ndocker compose up",
    localUrl: "http://localhost:4000/", docsUrl: "https://github.com/OWASP/NodeGoat",
    categories: ["injection", "authentication", "xss", "access-control", "misconfiguration", "info-disclosure", "csrf", "vulnerable-components", "open-redirect", "denial-of-service", "ssrf"],
  },
  {
    kind: "local", id: "dvna", name: "DVNA", loopbackOnly: true, maintained: false,
    dockerCommand: "docker run --name dvna -p 127.0.0.1:9090:9090 -d appsecco/dvna:sqlite",
    localUrl: "http://127.0.0.1:9090/", docsUrl: "https://github.com/appsecco/dvna",
    categories: ["injection", "authentication", "info-disclosure", "xxe", "access-control", "misconfiguration", "xss", "deserialization", "vulnerable-components", "logging", "csrf", "open-redirect"],
  },
  {
    kind: "local", id: "wackopicko", name: "WackoPicko", loopbackOnly: true, maintained: false,
    dockerCommand: "docker run -p 127.0.0.1:8080:80 -it adamdoupe/wackopicko",
    localUrl: "http://localhost:8080", docsUrl: "https://github.com/adamdoupe/WackoPicko",
    categories: ["xss", "sqli", "command-injection", "file-inclusion", "sessions", "access-control", "business-logic", "authentication"],
  },
  {
    kind: "local", id: "wrongsecrets", name: "OWASP WrongSecrets", loopbackOnly: true, maintained: true,
    dockerCommand: "docker run -p 127.0.0.1:8080:8080 -p 127.0.0.1:8090:8090 jeroenwillemsen/wrongsecrets:latest-no-vault",
    localUrl: "http://localhost:8080", docsUrl: "https://github.com/OWASP/wrongsecrets",
    categories: ["info-disclosure"],
  },
  {
    kind: "local", id: "bwapp", name: "bWAPP", loopbackOnly: true, maintained: false,
    dockerCommand: "docker run --rm -p 127.0.0.1:8081:80 raesene/bwapp", imagePublisher: "raesene",
    note: msg("Once it runs, open /install.php one time to create its database."),
    localUrl: "http://127.0.0.1:8081/", docsUrl: "http://www.itsecgames.com/bugs.htm",
    categories: ["sqli", "command-injection", "xss", "csrf", "ldap-injection", "xpath-injection", "xxe", "ssrf", "authentication", "sessions", "access-control", "file-upload", "file-inclusion", "misconfiguration", "info-disclosure", "clickjacking", "cors", "vulnerable-components"],
  },
  {
    kind: "local", id: "xvwa", name: "XVWA", loopbackOnly: true, maintained: false,
    dockerCommand: "docker run --rm -p 127.0.0.1:8082:80 santosomar/xvwa", imagePublisher: "santosomar",
    note: msg("Once it runs, open /xvwa/setup/ one time to create its database."),
    localUrl: "http://127.0.0.1:8082/xvwa/", docsUrl: "https://github.com/s4n7h0/xvwa",
    categories: ["sqli", "command-injection", "xpath-injection", "formula-injection", "xss", "csrf", "ssrf", "file-inclusion", "file-upload", "deserialization", "sessions", "access-control", "weak-crypto", "open-redirect", "ssti"],
  },
  {
    kind: "local", id: "security-shepherd", name: "OWASP Security Shepherd", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/OWASP/SecurityShepherd.git\ncd SecurityShepherd\nmvn -Pdocker clean package -DskipTests\ndocker compose up -d --build",
    note: msg("Also needs Maven and a Java Development Kit (JDK) on this machine."),
    localUrl: "https://localhost", docsUrl: "https://github.com/OWASP/SecurityShepherd",
    categories: ["sqli", "xss", "csrf", "access-control", "sessions", "weak-crypto", "misconfiguration", "open-redirect", "input-validation"],
  },
  {
    kind: "local", id: "hackazon", name: "Hackazon", loopbackOnly: true, maintained: false,
    dockerCommand: "docker run --rm -p 127.0.0.1:8083:80 ianwijaya/hackazon", imagePublisher: "ianwijaya",
    localUrl: "http://127.0.0.1:8083/", docsUrl: "https://github.com/rapid7/hackazon",
    categories: ["xss", "csrf", "sqli", "command-injection", "file-upload", "file-inclusion", "xxe"],
  },
  {
    kind: "local", id: "vulnerableapp", name: "OWASP VulnerableApp", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/SasanLabs/VulnerableApp.git\ncd VulnerableApp\ndocker compose pull\ndocker compose up",
    localUrl: "http://localhost", docsUrl: "https://github.com/SasanLabs/VulnerableApp",
    categories: ["jwt", "command-injection", "weak-crypto", "file-upload", "file-inclusion", "sqli", "xss", "xxe", "open-redirect", "ssrf", "access-control", "clickjacking", "ldap-injection", "authentication", "deserialization", "sessions", "cache-poisoning"],
  },
  {
    kind: "local", id: "dv-restaurant", name: "Damn Vulnerable RESTaurant API", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/theowni/Damn-Vulnerable-RESTaurant-API-Game.git\ncd Damn-Vulnerable-RESTaurant-API-Game\nmkdir postgres_data\ndocker compose up -d",
    localUrl: "http://localhost:8091", docsUrl: "https://github.com/theowni/Damn-Vulnerable-RESTaurant-API-Game",
    categories: ["api"],
  },
  {
    kind: "local", id: "brokencrystals-local", name: "Broken Crystals", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/NeuraLegion/brokencrystals.git\ncd brokencrystals\ndocker compose --file=compose.local.yml up -d",
    localUrl: "http://localhost:3000", docsUrl: "https://github.com/NeuraLegion/brokencrystals",
    categories: ["jwt", "authentication", "sessions", "csrf", "xss", "file-upload", "file-inclusion", "ssrf", "info-disclosure", "sqli", "ldap-injection", "xpath-injection", "command-injection", "ssti", "xxe", "open-redirect", "access-control", "business-logic", "prototype-pollution", "api", "ai-llm"],
  },
  {
    kind: "local", id: "vuln-bank", name: "Vuln Bank", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/Commando-X/vuln-bank.git\ncd vuln-bank\ndocker compose up -d --build",
    localUrl: "http://localhost:5000", docsUrl: "https://github.com/Commando-X/vuln-bank",
    categories: ["sqli", "xss", "csrf", "ssrf", "jwt", "authentication", "sessions", "access-control", "file-upload", "file-inclusion", "info-disclosure", "business-logic", "graphql", "api", "ai-llm"],
  },
  {
    // The project gives port 8000 of lvh.me, a public name for 127.0.0.1: the address is written here, so that no outside name is used.
    kind: "local", id: "pygoat", name: "PyGoat", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/adeyosemanputra/pygoat.git\ncd pygoat\ndocker compose up -d",
    localUrl: "http://127.0.0.1:8000", docsUrl: "https://github.com/adeyosemanputra/pygoat",
    categories: ["not-documented"],
  },
  {
    kind: "local", id: "railsgoat", name: "OWASP RailsGoat", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/OWASP/railsgoat.git\ncd railsgoat\ndocker compose build\ndocker compose run web rails db:setup\ndocker compose up",
    localUrl: "http://localhost:3000", docsUrl: "https://github.com/OWASP/railsgoat",
    categories: ["sqli", "xss", "authentication", "access-control"],
  },
  {
    kind: "local", id: "wavsep", name: "WAVSEP (ZAP fork)", loopbackOnly: true, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/zaproxy/wavsep.git\ncd wavsep\ndocker build -t zaproxy/wavsep .\ndocker run --rm -it -p 127.0.0.1:8080:8080 -p 127.0.0.1:3306:3306 zaproxy/wavsep",
    localUrl: "http://localhost:8080/wavsep/", docsUrl: "https://github.com/zaproxy/wavsep",
    categories: ["command-injection", "xxe"],
  },
  {
    kind: "local", id: "dsvw", name: "Damn Small Vulnerable Web (DSVW)", loopbackOnly: true, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/stamparm/DSVW.git\ncd DSVW\ndocker build . -t dsvw\ndocker run -p 127.0.0.1:65412:65412 dsvw",
    localUrl: "http://127.0.0.1:65412/", docsUrl: "https://github.com/stamparm/DSVW",
    categories: ["xss", "xxe", "xpath-injection", "sqli"],
  },
  {
    kind: "local", id: "javaspringvulny", name: "Java Spring Vulny (StackHawk)", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/kaakaww/javaspringvulny.git\ncd javaspringvulny\ndocker compose build\ndocker compose up -d",
    localUrl: "https://localhost:9000", docsUrl: "https://github.com/kaakaww/javaspringvulny",
    categories: ["sqli", "xss"],
  },
  {
    kind: "local", id: "hypejab", name: "HypeJab (Astra)", loopbackOnly: false, maintained: true,
    dockerCommand: "git clone -c core.autocrlf=input https://github.com/ricekot/hypejab.git\ncd hypejab\ndocker compose up",
    docsUrl: "https://github.com/getastra/hypejab",
    categories: ["xxe", "ssrf", "xss", "sqli", "ssti", "file-inclusion", "authentication", "graphql", "api", "info-disclosure", "vulnerable-components", "misconfiguration"],
  },
];

export const PRACTICE_TARGETS: readonly PracticeTarget[] = [...HOSTED_PRACTICE_TARGETS, ...LOCAL_PRACTICE_LABS];

const bareName = (hostname: string) => hostname.toLowerCase().replace(/\.+$/, "");
const HOSTED_NAMES: ReadonlySet<string> = new Set(HOSTED_PRACTICE_TARGETS.flatMap((entry) => entry.urls.map((url) => bareName(new URL(url).hostname))));

/** Whether a host name is one of the public practice sites, whatever the port. */
export const isPracticeHost = (hostname: string): boolean => HOSTED_NAMES.has(bareName(hostname));

/**
 * The scope entry a public practice site gets, or undefined for any other host: its name and the one port of the address, never
 * its subdomains. The permission covers that address, and a scope entry with no port would open every port of a shared machine.
 */
export function practiceScopeEntry(url: URL): string | undefined {
  if (!isPracticeHost(url.hostname)) return undefined;
  return `${bareName(url.hostname)}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
}

/** The public practice site at exactly this address (host and port), if it is one. */
export function hostedPracticeAt(url: URL): HostedPracticeTarget | undefined {
  return HOSTED_PRACTICE_TARGETS.find((entry) => entry.urls.some((address) => new URL(address).host === url.host.toLowerCase()));
}

/** The strictest limit the owners of these host names state, or undefined when none states one. */
export function practiceRateLimit(hostnames: readonly string[]): { name: string; max: number } | undefined {
  const names = new Set(hostnames.map(bareName));
  const limited = HOSTED_PRACTICE_TARGETS.flatMap((entry) =>
    entry.maxRequestsPerSecond !== undefined && entry.urls.some((url) => names.has(new URL(url).hostname)) ? [{ name: entry.name, max: entry.maxRequestsPerSecond }] : []);
  return limited.sort((a, b) => a.max - b.max)[0];
}
