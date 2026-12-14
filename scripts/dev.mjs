import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import process from "node:process";
import { runtimeEnvironment } from "./node-runtime.mjs";

const KEYCHAIN_SERVICE = "posture-mon/elevenlabs/api-key";

let apiKey = "";
if (process.platform === "darwin") {
  try {
    apiKey = execFileSync("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // ElevenLabs is optional; the browser UI explains how to enable it.
  }
}

const executable = process.platform === "win32" ? "vinext.cmd" : "vinext";
const child = spawn(executable, ["dev", ...process.argv.slice(2)], {
  env: runtimeEnvironment({
    ...(apiKey ? { ELEVENLABS_API_KEY: apiKey } : {}),
    WRANGLER_LOG_PATH: ".wrangler/wrangler.log",
  }),
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
