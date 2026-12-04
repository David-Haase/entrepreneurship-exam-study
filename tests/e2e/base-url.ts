import { isIPv4 } from "node:net";

export function loopbackBaseUrl(value: string): string {
  const url = URL.parse(value);
  if (
    !url ||
    !isLoopback(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error("E2E_BASE_URL must use HTTP or HTTPS on a loopback IP address, such as http://127.0.0.1:4175");
  }
  return url.href;
}

function isLoopback(hostname: string): boolean {
  return hostname === "[::1]" || (hostname.startsWith("127.") && isIPv4(hostname));
}

// The suite writes progress. Keep the default server and overrides on literal loopback addresses.
export const ownServerPort = Number(process.env.E2E_PORT ?? 4175);
export const baseUrl = loopbackBaseUrl(process.env.E2E_BASE_URL ?? `http://127.0.0.1:${String(ownServerPort)}`);
