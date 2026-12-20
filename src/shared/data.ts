/**
 * What Settings says about the format of the files in the storage directory ("data version"). The numbers come from
 * src/core/migrations.ts; this file holds no logic of its own except the sentences, so the dashboard and a test can
 * share them.
 */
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
      detail: `A newer OmniWarrant has updated this storage directory (data version ${view.version}). This copy reads up to version ${view.supported}: close it and use the newer one.`,
    };
  }
  const last = view.converted
    ? ` The last update converted ${view.converted} ${view.converted === 1 ? "file" : "files"}${view.convertedAt ? ` on ${view.convertedAt.slice(0, 10)}` : ""}.`
    : "";
  return {
    value,
    detail: `The format of the files in the storage directory. Before an update rewrites a file, OmniWarrant keeps a copy beside it, ending in .bak, and it refuses to start on data written by a newer version.${last}`,
  };
}
