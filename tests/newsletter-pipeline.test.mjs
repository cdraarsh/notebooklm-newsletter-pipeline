import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runPipeline } from "../scripts/daily-newsletter-pipeline.mjs";
import {
  loadNewsletterConfig,
  readHistoryEntry,
} from "../scripts/newsletter-common.mjs";
import {
  parseRunnerArgs,
  runNewsletter,
} from "../scripts/newsletter-runner.mjs";

const date = "2026-07-23";
const summary = [
  "## Media operations",
  "- The fictional City Desk newsletter publishes a Friday event calendar.",
  "- The fictional Studio Notes newsletter outlines a checklist for caption review.",
].join("\n");

function fixture(t, overrides = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "newsletter providers "));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const env = {
    RECIPIENT_EMAIL: "reader@example.com",
    NOTEBOOK_URL: "https://notebooklm.google.com/notebook/test-notebook",
    NOTEBOOK_RESET_CONFIRMED: "true",
    NOTEBOOK_RESET_NOTEBOOK_ID: "test-notebook",
    NEWSLETTER_STATE_DIR: stateDir,
    ...overrides,
  };
  const config = loadNewsletterConfig(env);
  const messages = [];
  const commands = [];
  const uploads = [];
  const sources = [];
  const state = {
    sourceFailure: false,
    emptySummary: false,
    failedDownload: false,
    gmailFailure: null,
    lostSendReceipt: false,
  };
  const fixtureMail = {
    one: {
      title: "City Desk",
      body: "City Desk will publish its event calendar every Friday.",
    },
    two: {
      title: "Studio Notes",
      body: "Studio Notes shared a checklist for caption review.",
    },
  };
  const openClient = async () => ({
    async callTool({ name, arguments: args }) {
      if (state.gmailFailure === name) {
        return { content: [{ text: "Error: Fixture Gmail failure." }] };
      }
      switch (name) {
        case "search_emails":
          return {
            content: [
              {
                text: "ID: one\nSubject: City Desk\nID: two\nSubject: Studio Notes",
              },
            ],
          };
        case "read_email":
          return {
            content: [
              {
                text: `Subject: ${fixtureMail[args.messageId].title}\n\n${fixtureMail[args.messageId].body}`,
              },
            ],
          };
        case "send_email":
          messages.push(args);
          if (state.lostSendReceipt)
            throw new Error("Fixture delivery response lost.");
          return {
            content: [{ text: "Email sent successfully with ID: example-id" }],
          };
        default:
          throw new Error(`Unexpected test tool ${name}`);
      }
    },
    async close() {},
  });
  function notebook(args) {
    const [resource, action] = args;
    commands.push(`${resource} ${action}`);
    switch (`${resource} ${action}`) {
      case "source list":
        return "old-source-id";
      case "source delete":
        return "";
      case "source add":
        sources.push(args[args.indexOf("--text") + 1]);
        if (state.sourceFailure && args.includes("Studio Notes")) {
          throw new Error("Fixture source import failed.");
        }
        return "";
      case "notebook query":
        return JSON.stringify({ answer: state.emptySummary ? "   " : summary });
      case "studio status":
        return args.includes("--artifact-id") ? '{"status":"completed"}' : "[]";
      case "audio create":
      case "video create":
        return JSON.stringify({ artifact_id: `fixture-${resource}` });
      case "download audio":
      case "download video":
        writeFileSync(
          args.at(-1),
          state.failedDownload ? "partial" : "fixture media",
        );
        if (state.failedDownload) throw new Error("Fixture download failed.");
        return "";
      default:
        throw new Error(`Unexpected test command ${resource} ${action}`);
    }
  }
  const run = (flags = ["--scheduled"]) => {
    const options = parseRunnerArgs(flags);
    return runNewsletter({
      env,
      now: new Date(2026, 6, 24, 12),
      options,
      execute: async ({ date: requestedDate }) => {
        await runPipeline(
          config,
          { ...options, date: requestedDate },
          {
            notebook,
            openClient,
            driveCommand: (args) => {
              uploads.push(args);
              return "https://example.com/fixture";
            },
            wait: async () => {},
          },
        );
        return 0;
      },
    });
  };
  return { config, commands, messages, state, run, uploads, sources };
}

test("builds and delivers a digest to a fixture mailbox and records success", async (t) => {
  const f = fixture(t);
  const result = await f.run();

  assert.equal(result.status, "done");
  assert.equal(f.messages.length, 1);
  assert.deepEqual(f.sources, [
    "City Desk will publish its event calendar every Friday.",
    "Studio Notes shared a checklist for caption review.",
  ]);
  const [message] = f.messages;
  assert.deepEqual(message.to, ["reader@example.com"]);
  assert.equal(message.subject, `Newsletter Digest - ${date}`);
  assert.match(message.body, /Sources processed: 2/);
  assert.match(message.htmlBody, /fictional City Desk newsletter/i);
  assert.equal(readHistoryEntry(f.config.historyDir, date).success, true);
  assert.equal((await f.run()).status, "already-done");
  assert.equal(f.messages.length, 1);

  assert.equal(
    readFileSync(
      new URL("../docs/example-digest.html", import.meta.url),
      "utf8",
    ),
    message.htmlBody + "\n",
  );
});

test("keeps a date retryable after a partial source import", async (t) => {
  const f = fixture(t);
  f.state.sourceFailure = true;
  assert.equal((await f.run()).status, "failed");
  assert.ok(!f.commands.includes("notebook query"));
  assert.equal(f.messages.length, 0);
  assert.equal(readHistoryEntry(f.config.historyDir, date).success, false);

  f.state.sourceFailure = false;
  assert.equal((await f.run()).status, "done");
  assert.equal(f.messages.length, 1);
});

test("retries the summary and sends no email when all answers are empty", async (t) => {
  const f = fixture(t);
  f.state.emptySummary = true;
  assert.equal((await f.run()).status, "failed");
  assert.equal(
    f.commands.filter((command) => command === "notebook query").length,
    3,
  );
  assert.equal(f.messages.length, 0);
  assert.equal(readHistoryEntry(f.config.historyDir, date).success, false);
});

test("retains previous media when a new download fails before publication", async (t) => {
  const f = fixture(t, { RCLONE_REMOTE: "unused", DRIVE_FOLDER: "newsletter" });
  const oldMedia = join(f.config.audioDir, `newsletter-${date}.m4a`);
  mkdirSync(f.config.audioDir, { recursive: true });
  writeFileSync(oldMedia, "old complete media");
  f.state.failedDownload = true;

  assert.equal((await f.run()).status, "done");
  assert.match(
    f.messages[0].body,
    /Audio: not configured or generation failed/,
  );
  assert.deepEqual(f.uploads, []);
  assert.equal(readFileSync(oldMedia, "utf8"), "old complete media");
  assert.deepEqual(readdirSync(f.config.audioDir), [`newsletter-${date}.m4a`]);
});

test("rejects text-returned Gmail errors without stamping successful delivery", async (t) => {
  for (const operation of ["search_emails", "read_email", "send_email"]) {
    const f = fixture(t);
    f.state.gmailFailure = operation;
    assert.equal((await f.run()).status, "failed");
    assert.equal(f.messages.length, 0);
    assert.equal(readHistoryEntry(f.config.historyDir, date).success, false);
    if (operation !== "send_email")
      assert.ok(!f.commands.includes("source delete"));
  }
});

test("holds an ambiguous submission until the operator verifies Gmail Sent", async (t) => {
  const f = fixture(t);
  f.state.lostSendReceipt = true;
  assert.equal((await f.run()).status, "failed");
  assert.equal(f.messages.length, 1);

  f.state.lostSendReceipt = false;
  assert.equal((await f.run()).status, "delivery-uncertain");
  assert.equal((await f.run(["--force"])).status, "delivery-uncertain");
  assert.equal(f.messages.length, 1);

  assert.equal((await f.run(["--confirm-sent"])).status, "reconciled");
  assert.equal(readHistoryEntry(f.config.historyDir, date).success, true);
  assert.equal((await f.run()).status, "already-done");
  assert.equal(f.messages.length, 1);
});

test("backfills a confirmed submission after an interrupted runner history write", async (t) => {
  const f = fixture(t);
  assert.equal((await f.run()).status, "done");
  rmSync(join(f.config.historyDir, `${date}.json`));

  assert.equal((await f.run()).status, "already-done");
  assert.equal(readHistoryEntry(f.config.historyDir, date).success, true);
  assert.equal(f.messages.length, 1);
});

test("allows a retry after the operator verifies there was no delivery", async (t) => {
  const f = fixture(t);
  f.state.gmailFailure = "send_email";
  assert.equal((await f.run()).status, "failed");
  assert.equal((await f.run()).status, "delivery-uncertain");
  assert.equal(f.messages.length, 0);

  f.state.gmailFailure = null;
  assert.equal((await f.run(["--confirm-unsent"])).status, "reconciled");
  assert.equal((await f.run()).status, "done");
  assert.equal(f.messages.length, 1);
});
