import { appendFileSync } from "node:fs";
import { CheckReport } from "./types.js";

/** Optional audit trail: one JSON line per decision, with the figures and their sources. */
export function logDecision(report: CheckReport, path = process.env.QUOTEGUARD_LOG) {
  if (!path) return;
  appendFileSync(path, JSON.stringify(report) + "\n");
}
