import assert from "node:assert/strict";
import test from "node:test";

// Run against a local Next server with NEXT_TEST_BASE_URL=http://127.0.0.1:3000.
const testBaseUrl = process.env.NEXT_TEST_BASE_URL;
if (testBaseUrl && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(testBaseUrl).hostname)) {
  throw new Error("NEXT_TEST_BASE_URL must point to a local test server");
}

test("page responses preserve security headers and allow popup integrations", { skip: !testBaseUrl }, async () => {
  const response = await fetch(new URL("/", testBaseUrl));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin-allow-popups");
  assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");
  assert.equal(response.headers.get("x-powered-by"), null);
});

test("a valid router-state request reaches the application", { skip: !testBaseUrl }, async () => {
  const tree = encodeURIComponent(JSON.stringify(["", { children: ["__PAGE__", {}] }]));
  const response = await fetch(new URL("/", testBaseUrl), {
    headers: { RSC: "1", "Next-Router-State-Tree": tree },
    redirect: "follow",
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin-allow-popups");
});
