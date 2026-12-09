/**
 * GET a JSON document, falling back to the system curl when Node's own TLS
 * connection is refused.
 *
 * Some sites sit behind bot protection that resets connections from Node's
 * TLS stack (seen with poe.ninja: ECONNRESET from fetch and https, while curl
 * on the same machine and IP gets 200). curl ships with Windows 10+ and
 * nearly every Linux/macOS install, so it is a dependable second path.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";

function curlBinary(): string {
  if (process.platform === "win32") {
    const system = `${process.env.SystemRoot || "C:\\Windows"}\\System32\\curl.exe`;
    if (fs.existsSync(system)) return system;
  }
  return "curl";
}

function viaCurl(url: string, userAgent: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      curlBinary(),
      ["-s", "-f", "-L", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", userAgent, "-H", "Accept: application/json", url],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) return reject(new Error(`curl failed for ${url}: ${error.message}`));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error(`Non-JSON response from ${url}`));
        }
      },
    );
  });
}

/** Network-level failure (reset, refused, TLS), as opposed to an HTTP error status. */
const isConnectionFailure = (error: unknown) =>
  error instanceof TypeError || /ECONNRESET|ECONNREFUSED|EPIPE|socket|TLS/i.test(String((error as { cause?: { code?: string } })?.cause?.code ?? error));

export async function getJson<T>(url: string, userAgent: string, timeoutMs = 30000): Promise<T> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": userAgent, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return (await res.json()) as T;
  } catch (error) {
    if (!isConnectionFailure(error)) throw error;
    return (await viaCurl(url, userAgent, timeoutMs)) as T;
  }
}
