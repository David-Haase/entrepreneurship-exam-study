import assert from "node:assert/strict";
import { test } from "node:test";
import { loopbackBaseUrl } from "../e2e/base-url.ts";

test("the browser suite accepts HTTP targets on literal IPv4 and IPv6 loopback", () => {
  assert.equal(loopbackBaseUrl("http://127.0.0.1:4175"), "http://127.0.0.1:4175/");
  assert.equal(loopbackBaseUrl("https://127.0.0.2"), "https://127.0.0.2/");
  assert.equal(loopbackBaseUrl("http://[::1]:4175"), "http://[::1]:4175/");
});

test("the browser suite rejects remote URLs, DNS names and non-HTTP targets", () => {
  for (const value of [
    "https://entrepreneurship-exam-study.netlify.app",
    "http://127.example.test",
    "http://127.0.0.1@example.test",
    "http://0.0.0.0:4175",
    "http://localhost:4175",
    "http://[::]:4175",
    "ftp://127.0.0.1",
    "not an address"
  ]) {
    assert.throws(() => loopbackBaseUrl(value), /E2E_BASE_URL must use HTTP or HTTPS on a loopback IP address/);
  }
});
