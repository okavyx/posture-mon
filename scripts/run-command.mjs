import { spawn } from "node:child_process";
import process from "node:process";
import { runtimeEnvironment } from "./node-runtime.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("No command was supplied to the Node runtime launcher.");

const child = spawn(command, args, {
  env: runtimeEnvironment(),
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
