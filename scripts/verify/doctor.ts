import { parseArgs } from "node:util";
import { doctor, parsePort } from "./lib.ts";

// Usage: node scripts/verify/doctor.ts [--port N]. Read-only; exits 1 with a one-line reason.
const { values } = parseArgs({ options: { port: { type: "string" } } });
const health = await doctor(parsePort(values.port));
if (health.ok) {
  console.log(health.summary);
} else {
  console.error(`doctor: ${health.reason}`);
  process.exitCode = 1;
}
