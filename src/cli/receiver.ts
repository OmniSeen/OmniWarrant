import { randomBytes } from "node:crypto";
import { RECEIVER_HOST, startReceiver } from "../harnesses/pentest/receiver";

/** `omniwarrant receiver`: the person's own callback receiver, on loopback, until Ctrl+C (the server keeps the process alive). */
export function runReceiver(port: string | undefined, print: (line: string) => void = console.log, listen: typeof startReceiver = startReceiver): void {
  const number = Number(port ?? 8787);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new Error("--port must be a port number.");
  const given = process.env.OMNIWARRANT_RECEIVER_TOKEN?.trim();
  if (given && !/^[A-Za-z0-9_-]{16,200}$/.test(given)) throw new Error("OMNIWARRANT_RECEIVER_TOKEN must be 16 to 200 letters, digits, - or _.");
  const token = given || randomBytes(24).toString("hex");
  listen({ token, port: number });
  print(`Callback receiver listening on http://${RECEIVER_HOST}:${number} (this computer only). Publish it over https, then enter its address and token under Settings, Tools.`);
  if (!given) print(`Token: ${token}`);
}
