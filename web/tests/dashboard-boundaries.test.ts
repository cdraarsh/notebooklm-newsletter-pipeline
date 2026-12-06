import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  loadNewsletterConfig,
  parseEnvFile,
} from "../../scripts/newsletter-common.mjs";

import {
  assertLocalRequest,
  assertSameOriginMutation,
  parseByteRange,
  readEnvFile,
  validatePipelineEnv,
  writeEnvFile,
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

test("saving dashboard settings preserves the runner's dotenv configuration", () => {
  const directory = mkdtempSync(join(tmpdir(), "newsletter-env-"));
  try {
    const path = join(directory, ".env");
    const example = readFileSync(
      new URL("../../.env.example", import.meta.url),
      "utf8",
    );
    const original = `${example.replace('NOTEBOOK_RESET_CONFIRMED="false"', 'NOTEBOOK_RESET_CONFIRMED="true"').replace('NOTEBOOK_RESET_NOTEBOOK_ID=""', 'NOTEBOOK_RESET_NOTEBOOK_ID="YOUR_NOTEBOOK_ID"')}export GMAIL_LABELS="old" # keep this comment
CUSTOM_TEXT='two lines
GMAIL_LABELS=not-a-setting'
`;
    writeFileSync(path, original);

    // The form submits all fields, including the unchanged default arguments.
    const initial = readEnvFile(path);
    const originalArgs = JSON.parse(initial.GMAIL_MCP_ARGS_JSON);
    writeEnvFile({ ...initial, GMAIL_LABELS: "reader's notes # daily" }, path);
    const updated = readFileSync(path, "utf8");
    const runner = loadNewsletterConfig(parseEnvFile(updated), directory);
    assert.deepEqual(runner.gmailArgs, originalArgs);
    assert.equal(runner.gmailLabel, "reader's notes # daily");
    assert.match(updated, /^export GMAIL_LABELS=.* # keep this comment$/m);
    assert.equal(
      parseEnvFile(updated).CUSTOM_TEXT,
      "two lines\nGMAIL_LABELS=not-a-setting",
    );

    const args = ["--file", String.raw`C:\new\reader's file`];
    const command = String.raw`C:\new\reader\node.exe`;
    writeEnvFile(
      { GMAIL_MCP_ARGS_JSON: JSON.stringify(args), GMAIL_MCP_COMMAND: command },
      path,
    );
    const custom = loadNewsletterConfig(
      parseEnvFile(readFileSync(path, "utf8")),
      directory,
    );
    assert.deepEqual(custom.gmailArgs, args);
    assert.equal(custom.gmailCommand, command);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
