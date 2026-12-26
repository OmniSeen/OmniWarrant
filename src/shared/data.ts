/**
 * What Settings says about the format of the files in the storage directory ("data version"). The numbers come from
 * src/core/migrations.ts; this file holds no logic of its own except the sentences, so the dashboard and a test can
 * share them.
 */
import { say } from "./i18n-mark";

export interface DataVersionView {
  /** The data version the storage directory is at. */
  version: number;
  /** The newest data version this OmniWarrant reads and writes. */
  supported: number;
  /** How many files the last update converted, each kept beside the new file as a .bak copy. Absent when none was. */
  converted?: number;
  /** When that conversion happened (ISO time). */
  convertedAt?: string;
}

/** The value and the explanation of Settings > Workspace > Data version. */
export function dataVersionSummary(view: DataVersionView): { value: string; detail: string } {
  const value = String(view.version);
  if (view.version > view.supported) {
    return {
      value,
      detail: say("A newer OmniWarrant has updated this storage directory (data version {version}). This copy reads up to version {supported}: close it and use the newer one.", { version: view.version, supported: view.supported }),
    };
  }
  const format = say("The format of the files in the storage directory. Before an update rewrites a file, OmniWarrant keeps a copy beside it, ending in .bak, and it refuses to start on data written by a newer version.");
  return { value, detail: view.converted ? `${format} ${lastConversion(view.converted, view.convertedAt?.slice(0, 10))}` : format };
}

function lastConversion(converted: number, date: string | undefined): string {
  if (date) return converted === 1 ? say("The last update converted 1 file on {date}.", { date }) : say("The last update converted {converted} files on {date}.", { converted, date });
  return converted === 1 ? say("The last update converted 1 file.") : say("The last update converted {converted} files.", { converted });
}
