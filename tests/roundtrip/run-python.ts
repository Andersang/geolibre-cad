import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHECK_SCRIPT = resolve(REPO_ROOT, "tests", "roundtrip", "check_dxf.py");

/** Result of a DXF round-trip check. */
export interface DxfCheckResult {
  /** True when the Python checker exited with status 0. */
  ok: boolean;
  /** Combined stdout and stderr of the checker. */
  report: string;
}

/**
 * Validate a DXF file with `check_dxf.py` (ezdxf) against an expected-content JSON file.
 *
 * The interpreter is `process.env.GCE_PYTHON`, or `../.tools/pyenv/bin/python` resolved
 * against the repository root.
 *
 * @param dxfPath - Path of the DXF file to check.
 * @param expectedPath - Path of the expected-content JSON file.
 * @returns Whether the check passed, plus the checker's report.
 * @throws If the Python interpreter cannot be spawned.
 */
export function runDxfCheck(dxfPath: string, expectedPath: string): Promise<DxfCheckResult> {
  const python = process.env.GCE_PYTHON ?? resolve(REPO_ROOT, "../.tools/pyenv/bin/python");
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python, [CHECK_SCRIPT, dxfPath, expectedPath]);
    let report = "";
    child.stdout.on("data", (chunk: Buffer) => (report += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (report += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({ ok: code === 0, report });
    });
  });
}
