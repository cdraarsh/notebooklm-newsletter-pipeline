import assert from "node:assert/strict";
import test from "node:test";

import {
  assertLocalRequest,
  assertSameOriginMutation,
  parseByteRange,
  validatePipelineEnv,
} from "../lib/pipeline.ts";

function localRequest(headers: HeadersInit = {}) {
  return new Request("http://127.0.0.1:3000/api/status", {
    headers: { host: "127.0.0.1:3000", ...headers },
  });
}

test("dashboard accepts loopback requests and rejects forwarded or remote hosts", () => {
  assert.doesNotThrow(() => assertLocalRequest(localRequest()));
  assert.throws(
    () => assertLocalRequest(localRequest({ forwarded: "for=127.0.0.1" })),
    /Proxied/,
  );
  assert.throws(
    () =>
      assertLocalRequest(
        new Request("http://example.com/api/status", {
          headers: { host: "example.com" },
        }),
      ),
    /localhost/,
  );
});

test("dashboard mutations require the exact loopback origin", () => {
  assert.doesNotThrow(() =>
    assertSameOriginMutation(localRequest({ origin: "http://127.0.0.1:3000" })),
  );
  assert.throws(
    () =>
      assertSameOriginMutation(localRequest({ origin: "https://example.com" })),
    /cross-origin/,
  );
});

test("media byte ranges handle full, bounded, open, suffix, and invalid requests", () => {
  assert.equal(parseByteRange(null, 100), null);
  assert.deepEqual(parseByteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.equal(parseByteRange("items=0-1", 100), undefined);
  assert.equal(parseByteRange("bytes=100-101", 100), undefined);
  assert.equal(parseByteRange("bytes=0-0", 0), undefined);
});

test("dashboard settings reject committable state and OAuth paths", () => {
  const valid = {
    RECIPIENT_EMAIL: "reader@example.com",
    NOTEBOOK_URL: "https://notebooklm.google.com/notebook/notebook-id",
    NOTEBOOK_RESET_CONFIRMED: "true",
    NOTEBOOK_RESET_NOTEBOOK_ID: "notebook-id",
  };
  assert.doesNotThrow(() => validatePipelineEnv(valid));
  assert.throws(
    () => validatePipelineEnv({ ...valid, GMAIL_MCP_COMMAND: "   " }),
    /GMAIL_MCP_COMMAND/,
  );
  assert.throws(
    () =>
      validatePipelineEnv({
        ...valid,
        NEWSLETTER_STATE_DIR: "artifacts/state",
      }),
    /NEWSLETTER_STATE_DIR/,
  );
  assert.throws(
    () =>
      validatePipelineEnv({ ...valid, YOUTUBE_WORKING_DIR: "youtube-cache" }),
    /YOUTUBE_WORKING_DIR/,
  );
});
