#!/usr/bin/env bun
import { z } from "zod";
import { runCli } from "./run";
import { safe } from "./display";
import { removeReplacedExecutable } from "../core/updates";

// After an update on Windows the old program is still beside this one, renamed aside because it was running. Delete it once
// the copy that ran the update has stopped. This does nothing anywhere else, never waits for anything and never fails.
void removeReplacedExecutable();
runCli(process.argv.slice(2)).catch(error => {
  console.error(`OmniWarrant: ${safe(error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ") : error instanceof Error ? error.message : "Unexpected error")}`);
  process.exitCode = 1;
});
