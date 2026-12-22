import { spawn } from "node:child_process";
import path from "node:path";
import { childEnv } from "../env.ts";

/**
 * Tells Windows every 30 seconds that the PC is in use, until this process ends. No power setting is changed, and the
 * screen may still turn off. Without this, a PC goes to sleep in the middle of a quiet night.
 */
function script(pid: number): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$signature = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
    "$power = Add-Type -PassThru -Namespace Chowkidar -Name Power -MemberDefinition $signature",
    `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) {`,
    // 1 is ES_SYSTEM_REQUIRED, which restarts the sleep timer. The call returns 0 when it fails.
    "  if ($power::SetThreadExecutionState(1) -eq 0) { exit 1 }",
    "  Start-Sleep -Seconds 30",
    "}"
  ].join("\n");
}

/** Returns a function that lets the PC sleep again. `onFailure` is called if Windows cannot be kept awake. */
export function keepAwake(onFailure: () => void): () => void {
  if (process.platform !== "win32") return () => {};
  const powershell = path.join(
    process.env.SystemRoot ?? String.raw`C:\Windows`, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
  );
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", script(process.pid)], {
    env: childEnv(),
    stdio: "ignore",
    windowsHide: true
  });
  let released = false;
  const failed = (): void => {
    if (!released) onFailure();
    released = true;
  };
  child.on("error", failed);
  child.on("exit", failed);
  child.unref();
  return () => {
    released = true;
    child.kill();
  };
}
