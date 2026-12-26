#!/usr/bin/env bun
/**
 * `bun run bench`: lists the challenges of a benchmark you downloaded (docs/BENCHMARKS.md). It starts nothing: a benchmark is
 * started from the dashboard's Benchmarks page, through the consent dialog.
 */
import { benchCommand } from "../src/harnesses/pentest/bench/command";

try {
  process.exitCode = await benchCommand(process.argv.slice(2), { print: line => console.log(line) });
} catch (error) {
  console.error(error instanceof Error ? error.message : "Unexpected error");
  process.exitCode = 1;
}
