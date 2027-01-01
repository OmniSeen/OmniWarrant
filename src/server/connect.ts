/* How an AI app is connected to this dashboard: the program it is to run, which speaks MCP (src/cli/mcp.ts). */
import { resolve } from "node:path";
import { dataHome } from "../core/files";
import { standalone } from "./embedded";

export interface ConnectCommand { command: string; args: string[] }

/** The full paths are given: an app that starts the program does not look where a terminal would. */
export function connectCommand(running: { home: string; port: number; savedPort: number }): ConnectCommand {
  const script = standalone || !process.argv[1] ? [] : [resolve(process.argv[1])];
  return {
    command: process.execPath,
    args: [...script, "mcp",
      ...(running.home !== dataHome() ? ["--home", running.home] : []),
      ...(running.port !== running.savedPort ? ["--port", String(running.port)] : [])],
  };
}
