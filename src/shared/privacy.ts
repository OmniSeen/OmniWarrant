import { fill, msg, say } from "./i18n-mark";
import { formatBytes, reasonLabel, viaLabels, type OutboundEntry, type OutboundReason, type OutboundTotal, type ProviderHosts } from "./outbound";

/**
 * What the Privacy screen shows: every way OmniWarrant can reach outside this machine, in one line each, and the record of
 * the connections it has made. Pure functions, so the dashboard's wording and defaults are tested without a screen.
 */

/** Whether a way of reaching outside happens when you use a feature, is switched on, is off until you ask, or never happens. */
export type ChannelState = "used" | "on" | "off" | "never";

export interface PrivacyChannel {
  id: "model" | "fallback" | "model-lists" | "connection-test" | "updates" | "sandbox" | "targets" | "practice-check" | "benchmarks" | "labs" | "github" | "quota" | "vuln-lookups" | "web-search" | "mcp" | "mcp-access" | "account" | "mailbox" | "callback" | "tunnel" | "accounts";
  title: string;
  /** One line: where it goes and what it carries. */
  line: string;
  /** What it does not carry, or what it does not cover. */
  note: string;
  state: ChannelState;
  stateLabel: string;
  /** The setting that switches it, when there is one. */
  setting?: "updateCheck" | "vulnLookups" | "webSearch";
  /** The codes of the record that belong to it. */
  reasons: OutboundReason[];
}

export interface ChannelInput {
  /** The chosen model provider: the default one in Settings. */
  provider: ProviderHosts;
  /** Automatic update checks are on: the setting is on and OMNIWARRANT_NO_UPDATE_CHECK does not switch them off. */
  updateCheck: boolean;
  /** This copy knows where releases are published and which key signs them; without both it never asks anyone. */
  updatesConfigured: boolean;
  /** A fallback model provider is chosen in Settings, for new pentests to start with. Off until the person chooses one. */
  fallback?: boolean;
  /** A GitHub account is connected (src/core/github.ts). Off until the person connects one on the GitHub page. */
  github?: boolean;
  /** The live availability check of the practice sites is on. Off until the person turns it on in the list of practice targets. */
  practiceLiveCheck?: boolean;
  /** Vulnerability lookups are on: the default, switchable off. */
  vulnLookups?: boolean;
  /** Web search by the model provider is on: the default, switchable off. */
  webSearch?: boolean;
  /** A mailbox or a callback receiver is set up (src/core/receivers.ts). The mailbox is off by default, the lab receiver on. */
  mailbox?: boolean;
  callback?: boolean;
  /** A temporary address for callbacks is switched on. Off until the person asks. */
  tunnel?: boolean;
  /** An AI app may work OmniWarrant (src/core/external-access.ts). Off until the person turns it on. */
  mcpAccess?: boolean;
  /** At least one MCP server is switched on. Off until the person adds one. */
  mcp?: boolean;
}

/** What the model line says in setup, before a provider has been chosen. */
export const CHOOSE_PROVIDER_LINE = msg("Source excerpts for scans, and target data for pentests, go to the model provider you choose in the next step, and nowhere else.");

/**
 * Every way OmniWarrant may reach outside this machine, with what each one is now. Nothing here is on unless the person turned it on.
 * The server builds the list and writes it in English; the dashboard shows each sentence through `tServer`.
 */
export function privacyChannels(input: ChannelInput): PrivacyChannel[] {
  const { provider } = input;
  const modelLine = provider.cli
    ? fill(msg("Source excerpts for scans, and target data for pentests, go to {provider}, a command line that connects to its own service."), { provider: provider.label })
    : provider.hosts[0]
      ? fill(msg("Source excerpts for scans, and target data for pentests, go to {provider} ({host})."), { provider: provider.label, host: provider.hosts[0] })
      : msg("Source excerpts for scans, and target data for pentests, go to the model provider you set up.");
  const updates: PrivacyChannel = !input.updatesConfigured
    ? { id: "updates", title: msg("Updates"), line: msg("This copy has no update source or signing key yet, so it never asks anyone about updates."), note: msg("Nothing about you or your work is ever sent."), state: "never", stateLabel: msg("Never"), reasons: ["update-check", "update-download"] }
    : input.updateCheck
      ? { id: "updates", title: msg("Updates"), line: msg("Asks the release repository for the newest version when you press Check for updates, and a few times a day because you turned automatic checks on."), note: msg("Nothing about you or your work is sent. A download is installed only if its signature is valid."), state: "on", stateLabel: msg("Automatic"), setting: "updateCheck", reasons: ["update-check", "update-download"] }
      : { id: "updates", title: msg("Updates"), line: msg("Asks the release repository for the newest version only when you press Check for updates."), note: msg("Nothing about you or your work is sent. Automatic checks are off until you turn them on."), state: "off", stateLabel: msg("Only when you ask"), setting: "updateCheck", reasons: ["update-check", "update-download"] };
  return [
    { id: "model", title: msg("AI model provider"), line: modelLine, note: msg("Nowhere else, and your API key goes only to the provider it belongs to. A pentest given a source folder also sends the files it reads there, and the open findings of a scan of that folder only if you tick Use the findings of this scan. A pentest also sends what is remembered of its target and the general lessons, unless you switched the memory off."), state: "used", stateLabel: msg("When you scan or pentest"), reasons: ["model", "pentest-model"] },
    {
      id: "fallback", title: msg("Fallback model provider"),
      line: msg("Only when you choose a fallback for a pentest, the pentest engine sends its model requests to that second provider whenever the first cannot answer: a refused key, no credit, an outage. They carry what the tester sends and reads (requests, responses and command output from the target, and its browser's screenshots), and every consent names that provider."),
      note: msg("Your key for it goes only to it. Nothing is sent to it while the first provider answers, and never after a provider declined a request on content grounds. Strict offline mode refuses a fallback on any provider but the chosen one."),
      state: input.fallback ? "on" : "off", stateLabel: input.fallback ? msg("Chosen in Settings") : msg("Off until you choose one"), reasons: ["pentest-model"],
    },
    { id: "accounts", title: msg("Subscription accounts and programs"), line: msg("Sign in opens the official login of Claude Code or Codex. Install downloads the program's official package from registry.npmjs.org."), note: msg("With several accounts, your source code or your target's data may go through any account listed on the Claude Code and Codex cards in Settings."), state: "used", stateLabel: msg("Only when you press Sign in or Install"), reasons: ["account-login", "program-install"] },
    { id: "model-lists", title: msg("Model lists and key checks"), line: msg("Asks a provider for its list of models, with your key, when you open Settings or save a key, and reads Morph's public price list. Settings also asks a signed-in Codex, on this computer, which account it uses."), note: msg("No source code, finding or target data is sent."), state: "used", stateLabel: msg("When you open Settings or save a key"), reasons: ["model-list", "key-check", "account-check"] },
    { id: "connection-test", title: msg("Provider connection test"), line: msg("Sends the provider you press Test connection on a few short made-up requests, with your key: a stand-in bash tool, a small JSON schema and, except for OpenAI, a look at the model list for its context window."), note: msg("No source code, finding or target data is sent, and nothing the provider answers is kept. It usually costs a few hundred to a few thousand tokens. Strict offline mode allows it for the chosen provider only."), state: "used", stateLabel: msg("Only when you press Test connection"), reasons: ["connection-test"] },
    updates,
    { id: "sandbox", title: msg("Pentest sandbox images"), line: msg("Docker downloads or builds the sandbox images once, before your first pentest, and builds a code analysis image when you press its Build button. OmniWarrant cannot see inside Docker, so each is recorded as one line."), note: msg("Nothing of yours is sent."), state: "used", stateLabel: msg("Once, before your first pentest"), reasons: ["image-pull", "image-build"] },
    { id: "targets", title: msg("Pentest traffic"), line: msg("The requests a pentest sends to its targets go through the egress proxy, which keeps them inside the scope you confirmed and paces them. Each run keeps its own proxy log. The consent dialog asks this computer's DNS resolver for the addresses of the hosts it lists only when you press Look up addresses, and each ask is recorded."), note: msg("Strict offline mode does not block them: they are the test itself. It does refuse the address lookups."), state: "used", stateLabel: msg("When you run a pentest"), reasons: ["target-lookup"] },
    {
      id: "practice-check", title: msg("Practice site availability"),
      line: msg("Only while Check availability live is on and the list of practice targets is open, asks the front page of each hosted practice site listed there whether it answers, about once a minute."),
      note: msg("Nothing of yours is sent: no source code, finding, target or key, and not the name of OmniWarrant. Each site sees your IP address, as with any visit. Strict offline mode refuses these requests."),
      state: input.practiceLiveCheck ? "on" : "off", stateLabel: input.practiceLiveCheck ? msg("While the list is open") : msg("Off until you turn it on"), reasons: ["practice-check"],
    },
    {
      id: "benchmarks", title: msg("Benchmark challenges"),
      line: msg("Only when you press Download or Update on the Benchmarks page, git downloads that benchmark's challenges from its publisher: from github.com, or from huggingface.co for TarantuBench."),
      note: msg("Nothing of yours is sent: no source code, finding, target or key. The publisher sees your IP address, as with any download. Strict offline mode refuses it."),
      state: "off", stateLabel: msg("Only when you ask"), reasons: ["bench-download"],
    },
    {
      id: "labs", title: msg("Local practice labs"),
      line: msg("Only when you press Start on a local lab, git downloads the lab's repository from github.com and Docker downloads or builds its images, which may download packages."),
      note: msg("Nothing of yours is sent. Those servers see your IP address, as with any download. Strict offline mode refuses it."),
      state: "off", stateLabel: msg("Only when you ask"), reasons: ["lab-download"],
    },
    {
      id: "github", title: "GitHub",
      line: msg("Only when you ask on the GitHub page. Connecting sends the public client ID of a GitHub App to github.com; listing your repositories sends your GitHub token to api.github.com; Analyze has git download the chosen repository from github.com, with the token in a request header. Auditing a public repository from its link has git download it from github.com with no token and no account."),
      note: msg("No source code, finding or target data is sent to GitHub. Strict offline mode refuses all of it, and Disconnect erases the token."),
      state: input.github ? "used" : "off", stateLabel: input.github ? msg("When you use the GitHub page") : msg("Off until you connect"), reasons: ["github-sign-in", "github-list", "github-download"],
    },
    {
      id: "quota", title: msg("Provider quota"),
      line: msg("Only when you press Show my quota, then each time a page that shows it opens, or when you ask the Assistant: asks your connected providers what is left of your account. Claude Code and Codex are run on this computer to answer; OpenRouter, DeepSeek, Moonshot AI, SiliconFlow and Morph are asked with your key for them."),
      note: msg("No source code, finding or target data is sent, and each key goes only to its own provider. Strict offline mode refuses it."),
      state: "off", stateLabel: msg("Only when you ask"), reasons: ["quota-check"],
    },
    {
      id: "vuln-lookups", title: msg("Vulnerability lookups"),
      line: msg("Only while they are on: the Assistant, code scans and pentests ask the NVD (services.nvd.nist.gov), CISA (www.cisa.gov), FIRST (api.first.org), OSV (api.osv.dev) and GitHub (api.github.com) about known vulnerabilities. Each request carries only a CVE or GHSA identifier, a product name and version, or a package name and version, which can be the name of a private package. A code scan sends OSV the name and exact version of each package in the project's lockfiles, leaving out those it can tell come from a private or local source. A saved NVD key goes to the NVD only."),
      note: msg("No source code, finding, target or account is sent. Each service sees your IP address. Answers are kept on this computer. Strict offline mode refuses it."),
      state: input.vulnLookups ? "on" : "off", stateLabel: input.vulnLookups ? msg("On") : msg("Off"), setting: "vulnLookups", reasons: ["vuln-lookup"],
    },
    {
      id: "web-search", title: msg("Web search"),
      line: msg("Only while it is on: when the Assistant or a pentest searches the web, your model provider runs the search on its own servers (OpenAI and Anthropic with their search tool, Claude Code with WebSearch). The model writes the search words, which may hold names, versions, error messages or other data from your targets or questions. OpenAI is asked to answer from its index only, without opening live pages."),
      note: msg("Each search is a separate request to the same provider that holds only the search words, and the provider bills it. OmniWarrant itself connects only to the provider. Each search is recorded. Code scans, and chats about one project, never search. Strict offline mode turns it off."),
      state: input.webSearch ? "on" : "off", stateLabel: input.webSearch ? msg("On") : msg("Off"), setting: "webSearch", reasons: ["web-search"],
    },
    {
      id: "mcp", title: msg("MCP servers"),
      line: msg("Only the servers you add and switch on in Settings. The Assistant's every tool call waits for your Run. A pentest calls only the servers you tick on its consent screen, without asking again, and sends the tool's name and the arguments the tester wrote. A command server is a program that runs on this computer with your rights and connects wherever it likes; a web server receives the calls at the address you typed."),
      note: msg("A pentest refuses arguments that name an address, a host or the target, and benchmarks never use a server. Strict offline mode refuses command servers and any address other than this computer."),
      state: input.mcp ? "on" : "off", stateLabel: input.mcp ? msg("On") : msg("Off until you add one"), reasons: ["mcp"],
    },
    {
      id: "mcp-access", title: msg("AI apps connected to OmniWarrant"),
      line: msg("Only while it is on: an AI app you connect on this computer, such as Claude Code or the Claude app, reads what it asks OmniWarrant for (projects, findings with the code they quote, pentest results, settings) and sends it to its own provider. What changes something or starts a scan or a pentest waits for your Run."),
      note: msg("OmniWarrant itself sends nothing: the app does, under its own terms. Keys and passwords are never handed over. Each call is recorded. Strict offline mode refuses it."),
      state: input.mcpAccess ? "on" : "off", stateLabel: input.mcpAccess ? msg("On") : msg("Off until you turn it on"), reasons: ["mcp-access"],
    },
    {
      id: "mailbox", title: msg("Mailbox for pentests"),
      line: msg("Only after you set it up in Settings, Tools, and only in a run whose consent named it: the pentest engine signs in to your IMAP server with your password and reads the mail sent to that run's own + addresses, or reads a mail trap on this computer for a lab."),
      note: msg("Your other mail is not read, and nothing is marked read. The password never reaches the sandbox or the model. The text of the run's messages is sent to the model provider."),
      state: input.mailbox ? "on" : "off", stateLabel: input.mailbox ? msg("On") : msg("Off until you set it up"), reasons: ["mailbox"],
    },
    {
      id: "callback", title: msg("Callback receiver for pentests"),
      line: msg("Only in a run whose consent named it: the target is asked to call a receiver, and the pentest engine reads what arrived there. The one on this computer, for labs, is on unless you switch it off in Settings, Tools. A real target gets none until you enter one you run yourself or ask for a temporary address."),
      note: msg("No third-party service is used, except the temporary address below when you ask for it. The sandbox never reads the receiver, and its scope does not change."),
      state: input.callback ? "on" : "off", stateLabel: input.callback ? msg("On") : msg("Off"), reasons: ["callback"],
    },
    {
      id: "tunnel", title: msg("Temporary address for callbacks (Cloudflare)"),
      line: msg("Only once you ask for it, and only in a run on a real target whose consent named it: the program cloudflared opens a random trycloudflare.com address to this computer and closes it with the run. What the target sends to that address passes through Cloudflare: the caller's address, headers, path and contents, which may hold data from the target."),
      note: msg("cloudflared is downloaded from Cloudflare's release on GitHub only after you confirm it. Cloudflare's terms and privacy policy apply."),
      state: input.tunnel ? "on" : "off", stateLabel: input.tunnel ? msg("On") : msg("Off until you ask for it"), reasons: ["tunnel", "tunnel-download"],
    },
    { id: "account", title: msg("Account and telemetry"), line: msg("OmniWarrant has no account, no telemetry, no usage events and no crash reports, and sends nothing to the people who make it."), note: msg("There is nothing to turn off."), state: "never", stateLabel: msg("Never"), reasons: [] },
  ];
}

/** The record as the Privacy screen shows it. */
export interface PrivacyView {
  /** Strict offline mode: only the chosen model provider may be reached. Off until the person turns it on. */
  strictOffline: boolean;
  /** The chosen model provider, and the hosts strict offline mode lets OmniWarrant reach for it. */
  provider: ProviderHosts;
  /** The file the record is kept in, on this machine. */
  logPath: string;
  channels: PrivacyChannel[];
  /** One row per destination and reason, newest first. */
  totals: OutboundTotal[];
  /** The newest connections, newest first. */
  recent: OutboundEntry[];
  /** Older connections were dropped to keep the file small. */
  trimmed: boolean;
  /** Why the record could not be read, when it could not. */
  problem?: string;
}
export interface PrivacyResponse { privacy: PrivacyView }

/** One line of the table of connections, as text. */
export interface ConnectionRow {
  key: string;
  destination: string;
  /** The destination is this machine: nothing left it. */
  local: boolean;
  why: string;
  who: string;
  calls: number;
  failed: number;
  refused: number;
  /** Sizes of bodies; a dash when OmniWarrant does not see this traffic. */
  sent: string;
  received: string;
  /** When the newest one started (ISO 8601). */
  last: string;
}

export function connectionRows(totals: readonly OutboundTotal[]): ConnectionRow[] {
  const size = (bytes: number | undefined) => bytes === undefined ? "—" : formatBytes(bytes);
  return totals.map(total => ({
    key: `${total.host}|${total.reason}|${total.via}`, destination: total.host, local: total.local, why: reasonLabel(total.reason), who: say(viaLabels[total.via]),
    calls: total.calls, failed: total.failed, refused: total.refused, sent: size(total.sent), received: size(total.received), last: total.last,
  }));
}

/** How a connection ended, in words. */
export function outcomeLabel(entry: Pick<OutboundEntry, "outcome" | "status">): string {
  switch (entry.outcome) {
    case "done": return entry.status ? say("Answered ({status})", { status: entry.status }) : say("Answered");
    case "failed": return entry.status ? say("Failed ({status})", { status: entry.status }) : say("Failed");
    case "refused": return say("Refused by strict offline mode");
    case "started": return say("Handed over");
  }
}
