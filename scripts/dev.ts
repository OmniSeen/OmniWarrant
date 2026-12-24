import { LocalWorkspace } from "../src/core/workspace";
import { createDemoWorkspace } from "../src/demo/workspace";
import { startDashboard } from "../src/server/index";
import { DEMO_API_PORT, demoRequested } from "../src/shared/demo";
import { createServer } from "vite";
// `--demo` serves made-up data (src/demo/) with a permanent banner and refuses every change: nothing real is read, written or sent.
const demo = demoRequested(process.argv.slice(2));
const workspace = demo ? createDemoWorkspace() : new LocalWorkspace();
const port = Number(process.env.OMNIWARRANT_DEV_API_PORT ?? (demo ? DEMO_API_PORT : 6969));
// The page's development server (vite.config.ts) proxies /api to this port.
process.env.OMNIWARRANT_DEV_API_PORT = String(port);
// No `lifecycle`: this development server has no owner's token to ask for (its page is on another origin), so it answers every local request.
// Run it on a machine you alone use. The dashboard `omniwarrant` starts never does this (src/server/session.ts).
const api = startDashboard({
  workspace,
  port,
  devOrigins: ["http://127.0.0.1:5173", "http://localhost:5173"],
  ...(demo ? { demo: true } : {}),
});
const web = await createServer();
await web.listen();
console.log(`OmniWarrant development${demo ? " (DEMONSTRATION: made-up data, nothing is saved or sent)" : ""}: http://127.0.0.1:5173`);
const stop = async () => {
  await workspace.shutdown();
  await web.close();
  await api.stop(true);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
