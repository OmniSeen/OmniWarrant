import { useEffect, useState, type FormEvent } from "react";
import type { McpServer, McpServersResponse, McpTestResponse, McpToolView, McpTransport } from "../../../src/shared/mcp";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Input } from "../components/controls/Input";
import { Select } from "../components/controls/Select";
import { Switch } from "../components/controls/Switch";
import { Textarea } from "../components/controls/Textarea";
import { EmptyState } from "../components/EmptyState";
import { Plug } from "../components/icons";
import { ErrorBanner, Spinner } from "../components/ui";
import { t } from "../i18n";

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** "NAME=value" or "Name: value" lines as a record; a line with no separator keeps its whole text as a name, which the server refuses. */
function pairs(text: string, separator: "=" | ":"): Record<string, string> {
  return Object.fromEntries(lines(text).map((line) => {
    const at = line.indexOf(separator);
    return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}

/** The MCP servers of Settings > Tools. A server the person adds here starts switched on; the Assistant has no way to add or switch one. */
export function McpServers() {
  const [servers, setServers] = useState<McpServer[]>();
  const [tested, setTested] = useState<{ id: string; tools: McpToolView[] }>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request<McpServersResponse>("/mcp", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setServers(result.servers); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, []);

  async function run(work: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try { await work(); return true; }
    catch (failure) { setError(errorMessage(failure)); return false; }
    finally { setBusy(false); }
  }
  const change = (path: string, method: string, body: unknown) => run(async () => {
    setServers((await request<McpServersResponse>(path, { method, body: JSON.stringify(body) })).servers);
  });
  const test = (id: string) => run(async () => {
    setTested(undefined);
    const result = await request<McpTestResponse>(`/mcp/${id}/test`, { method: "POST", body: "{}" });
    setTested({ id, tools: result.tools });
  });

  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("MCP servers")}</h2>
          <p>{t("Tools from servers you add. The Assistant's calls wait for your Run. A pentest uses only the servers you tick on its consent screen.")}</p>
          <p>{t("A command server is a program that runs on this computer with your rights. Add only programs you trust.")}</p>
        </div>
      </div>
      <ErrorBanner message={error} />
      <div className="settings-rows">
        {servers?.length === 0 && (
          <EmptyState compact icon={Plug} title={t("No MCP server yet")}>
            {t("Add one below, then switch it on.")}
          </EmptyState>
        )}
        {servers?.map((server) => (
          <div className="settings-row" key={server.id}>
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor={`mcp-${server.id}`}>{server.name}</label>
              <span className="settings-row-desc tools-command">
                {server.transport === "stdio" ? [server.command, ...server.args].join(" ") : server.url}
              </span>
              {server.envNames.length > 0 && <span className="settings-row-desc">{t("Variables: {names}", { names: server.envNames.join(", ") })}</span>}
              {server.headerNames.length > 0 && <span className="settings-row-desc">{t("Headers: {names}", { names: server.headerNames.join(", ") })}</span>}
              {tested?.id === server.id && (
                <span className="settings-row-desc" role="status">
                  {tested.tools.length ? t("Tools: {names}", { names: tested.tools.map((tool) => tool.name).join(", ") }) : t("This server offers no tool.")}
                </span>
              )}
            </div>
            <div className="settings-row-control tools-key">
              <Button type="button" className="button" disabled={busy} onClick={() => void test(server.id)}>{t("Test")}</Button>
              <Button type="button" className="button" disabled={busy} onClick={() => void change(`/mcp/${server.id}`, "DELETE", {})}>{t("Remove")}</Button>
              <Switch id={`mcp-${server.id}`} checked={server.enabled} disabled={busy} onCheckedChange={(enabled) => void change(`/mcp/${server.id}`, "PATCH", { enabled })} />
            </div>
          </div>
        ))}
      </div>
      <AddServer busy={busy || !servers} onAdd={(server) => change("/mcp", "POST", server)} />
      {busy && <Spinner size={14} />}
    </section>
  );
}

function AddServer({ busy, onAdd }: { busy: boolean; onAdd: (server: Record<string, unknown>) => Promise<boolean> }) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<McpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const complete = !!name.trim() && !!(transport === "stdio" ? command.trim() : url.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!complete) return;
    const added = await onAdd(transport === "stdio"
      ? { name, transport, command, args: lines(args), env: pairs(env, "="), enabled: true }
      : { name, transport, url, headers: pairs(headers, ":"), enabled: true });
    if (added) { setName(""); setCommand(""); setArgs(""); setEnv(""); setUrl(""); setHeaders(""); }
  }
  return (
    <form className="tools-server-form" onSubmit={(event) => void submit(event)}>
      <h3>{t("Add a server")}</h3>
      <label htmlFor="mcp-name">{t("Name")}</label>
      <Input id="mcp-name" value={name} maxLength={40} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      <label htmlFor="mcp-transport">{t("Type")}</label>
      <Select id="mcp-transport" value={transport} onValueChange={(value) => setTransport(value as McpTransport)}
        options={[{ value: "stdio", label: t("Program on this computer") }, { value: "http", label: t("Web address") }]} />
      {transport === "stdio" ? (
        <>
          <label htmlFor="mcp-command">{t("Command")}</label>
          <Input id="mcp-command" value={command} spellCheck={false} autoComplete="off" onChange={(event) => setCommand(event.target.value)} />
          <label htmlFor="mcp-args">{t("Arguments, one per line")}</label>
          <Textarea id="mcp-args" rows={3} value={args} spellCheck={false} onChange={(event) => setArgs(event.target.value)} />
          <label htmlFor="mcp-env">{t("Variables, one NAME=value per line")}</label>
          <Textarea id="mcp-env" rows={2} value={env} spellCheck={false} autoComplete="off" onChange={(event) => setEnv(event.target.value)} />
        </>
      ) : (
        <>
          <label htmlFor="mcp-url">{t("Address")}</label>
          <Input id="mcp-url" type="url" value={url} spellCheck={false} autoComplete="off" onChange={(event) => setUrl(event.target.value)} />
          <label htmlFor="mcp-headers">{t("Headers, one Name: value per line")}</label>
          <Textarea id="mcp-headers" rows={2} value={headers} spellCheck={false} autoComplete="off" onChange={(event) => setHeaders(event.target.value)} />
        </>
      )}
      <span className="settings-row-desc">{t("Variables and headers are kept like your keys and never shown again.")}</span>
      <Button type="submit" className="button" disabled={busy || !complete}>{t("Add server")}</Button>
    </form>
  );
}
