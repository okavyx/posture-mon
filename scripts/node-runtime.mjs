import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";

const MINIMUM_NODE_MAJOR = 22;

function supported(nodeExecutable) {
  if (!existsSync(nodeExecutable)) return false;
  try {
    const major = Number(execFileSync(nodeExecutable, ["-p", "process.versions.node.split('.')[0]"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim());
    return major >= MINIMUM_NODE_MAJOR;
  } catch {
    return false;
  }
}

export function resolveNodeBin() {
  const candidates = [
    process.execPath,
    join(homedir(), ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "node", "bin", "node"),
    "/opt/homebrew/opt/node@22/bin/node",
    "/usr/local/opt/node@22/bin/node",
  ];

  const executable = candidates.find(supported);
  if (!executable) {
    throw new Error(
      "Posture Monitor needs Node.js 22 or newer. Install Node 22, or run this project from Codex so its bundled runtime is available.",
    );
  }
  return dirname(executable);
}

export function runtimeEnvironment(extra = {}) {
  const nodeBin = resolveNodeBin();
  return {
    ...process.env,
    PATH: `${nodeBin}${delimiter}${process.env.PATH ?? ""}`,
    ...extra,
  };
}
