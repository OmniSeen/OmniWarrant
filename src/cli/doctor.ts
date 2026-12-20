import { z } from "zod";
import type { LocalWorkspace } from "../core/workspace";
import type { Docker } from "../harnesses/pentest/docker";
import type { DoctorHost } from "../core/doctor";
import { diagnoseInstall } from "../core/doctor-install";
import { renderReport, type DoctorReport } from "../shared/doctor";
import type { CliValues } from "./args";
import { portOccupant } from "./dashboard";
import { safe } from "./display";

/** What a test can replace: the Docker command and the machine the checks look at. */
export interface DoctorDependencies { docker?: Docker; host?: DoctorHost }

/** The report as the terminal shows it. Everything printed is cleaned: a path or a message may come from outside. */
export const renderDoctor = (report: DoctorReport): string => renderReport(report, safe);

/** `omniwarrant doctor`: prints the report, and sets exit code 1 when a check found a problem. */
export async function runDoctor(workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, values: Pick<CliValues, "json" | "port">, dependencies: DoctorDependencies = {}): Promise<DoctorReport> {
  const override = values.port === undefined ? undefined : z.coerce.number().int().min(1).max(65535).parse(values.port);
  const report = await diagnoseInstall(workspace, {
    ...dependencies, refreshProviders: true,
    port: { ...(override === undefined ? {} : { override }), occupant: port => portOccupant(workspace, port) },
  });
  console.log(values.json ? JSON.stringify(report, null, 2) : renderDoctor(report));
  if (!report.ok) process.exitCode = 1;
  return report;
}
