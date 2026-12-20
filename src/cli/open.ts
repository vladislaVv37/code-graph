import { spawn } from "node:child_process"

/** Opens the address in the system browser; a failure to start it is ignored. */
export function openBrowser(url: string): void {
  const [command, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]] as const
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true })
    child.on("error", () => {})
    child.unref()
  } catch {
    // nothing to show: the address is printed anyway
  }
}
