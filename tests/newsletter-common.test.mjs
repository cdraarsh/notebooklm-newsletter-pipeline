import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

import {
  DASHBOARD_EDITABLE_KEYS,
  assertCompleteNewsletterSet,
  assertMatchingOAuthRedirectUri,
  dateRange,
  escapeHtml,
  loadNewsletterConfig,
  localDateKey,
  markdownToHtml,
  newsletterDate,
  parseCommandArgs,
  parseOAuthClientRedirectUri,
  parseYouTubeHelperArgs,
  patchEnvText,
  redactCommandArgs,
  redactSensitiveText,
  resolveMediaPath,
} from "../scripts/newsletter-common.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function baseEnv(overrides = {}) {
  return {
    RECIPIENT_EMAIL: "reader@example.com",
    NOTEBOOK_URL: "https://notebooklm.google.com/notebook/notebook-id",
    NOTEBOOK_RESET_CONFIRMED: "true",
    NOTEBOOK_RESET_NOTEBOOK_ID: "notebook-id",
    ...overrides,
  };
}

test("uses local calendar dates instead of UTC or 24-hour subtraction", () => {
  const now = new Date(2026, 0, 1, 0, 30);
  assert.equal(localDateKey(now), "2026-01-01");
  assert.equal(newsletterDate(now, false), "2025-12-31");
  assert.equal(newsletterDate(now, true), "2026-01-01");
  assert.equal(dateRange("2025-12-31").display, "2025-12-31");
});

test("date ranges honor DST-short and DST-long local days", () => {
  const commonUrl = pathToFileURL(
    join(ROOT, "scripts/newsletter-common.mjs"),
  ).href;
  const program = `
    import { dateRange } from ${JSON.stringify(commonUrl)};
    const spring = dateRange("2026-03-08");
    const fall = dateRange("2026-11-01");
    console.log(JSON.stringify([
      spring.end.getTime() - spring.start.getTime(),
      fall.end.getTime() - fall.start.getTime()
    ]));
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", program],
    {
      encoding: "utf8",
      env: { ...process.env, TZ: "America/New_York" },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    23 * 60 * 60 * 1000,
    25 * 60 * 60 * 1000,
  ]);
});

test("parses command arguments only from JSON string arrays", () => {
  assert.deepEqual(
    parseCommandArgs('["--flag","a path/with spaces"]', "ARGS"),
    ["--flag", "a path/with spaces"],
  );
  assert.throws(() => parseCommandArgs("--flag value", "ARGS"), /JSON array/);
  assert.throws(() => parseCommandArgs('["ok", 2]', "ARGS"), /strings/);
});

test("uses the OAuth client's exact redirect URI and parses YouTube helper modes", () => {
  assert.equal(
    parseOAuthClientRedirectUri(
      JSON.stringify({ installed: { redirect_uris: ["http://localhost"] } }),
    ),
    "http://localhost",
  );
  assert.equal(
    parseOAuthClientRedirectUri(
      JSON.stringify({
        web: { redirect_uris: ["http://127.0.0.1:8080/callback"] },
      }),
    ),
    "http://127.0.0.1:8080/callback",
  );
  assert.throws(() => parseOAuthClientRedirectUri("{}"), /redirect URI/);
  assert.doesNotThrow(() =>
    assertMatchingOAuthRedirectUri("http://localhost", "http://localhost"),
  );
  assert.throws(
    () =>
      assertMatchingOAuthRedirectUri("http://localhost", "http://127.0.0.1"),
    /changed/,
  );
  assert.deepEqual(parseYouTubeHelperArgs([]), { mode: "authenticate" });
  assert.deepEqual(parseYouTubeHelperArgs(["oauth-code"]), {
    mode: "code",
    code: "oauth-code",
  });
  assert.deepEqual(
    parseYouTubeHelperArgs(["--test-upload", "/tmp/video.mp4"]),
    {
      mode: "upload",
      file: "/tmp/video.mp4",
    },
  );
  assert.throws(() => parseYouTubeHelperArgs(["--test-upload"]), /test MP4/);
});

test("validates core configuration and destructive reset acknowledgement", () => {
  const config = loadNewsletterConfig(baseEnv(), ROOT);
  assert.deepEqual(config.recipients, ["reader@example.com"]);
  assert.equal(config.gmailLabel, "newsletters");
  assert.deepEqual(config.gmailArgs, [
    "-y",
    "@gongrzhe/server-gmail-autoauth-mcp@1.1.11",
  ]);
  assert.throws(
    () =>
      loadNewsletterConfig(
        baseEnv({ NOTEBOOK_RESET_CONFIRMED: "false" }),
        ROOT,
      ),
    /NOTEBOOK_RESET_CONFIRMED=true/,
  );
  assert.throws(
    () =>
      loadNewsletterConfig(
        baseEnv({
          NOTEBOOK_URL: "https://notebooklm.google.com/notebook/another-id",
        }),
        ROOT,
      ),
    /NOTEBOOK_RESET_NOTEBOOK_ID/,
  );
  assert.throws(
    () =>
      loadNewsletterConfig(
        baseEnv({ NOTEBOOK_URL: "https://example.com/notebook/id" }),
        ROOT,
      ),
    /NOTEBOOK_URL/,
  );
  assert.throws(
    () =>
      loadNewsletterConfig(baseEnv({ RECIPIENT_EMAIL: "not-an-email" }), ROOT),
    /RECIPIENT_EMAIL/,
  );
});

test("enables optional integrations only when their complete configuration is present", () => {
  const partialDrive = loadNewsletterConfig(
    baseEnv({ RCLONE_REMOTE: "drive" }),
    ROOT,
  );
  assert.equal(partialDrive.drive.enabled, false);
  assert.match(partialDrive.warnings.join("\n"), /Drive disabled/);

  const drive = loadNewsletterConfig(
    baseEnv({
      RCLONE_REMOTE: "personal drive",
      DRIVE_FOLDER: "Newsletter Digests",
    }),
    ROOT,
  );
  assert.equal(drive.drive.enabled, true);

  const partialYoutube = loadNewsletterConfig(
    baseEnv({ YOUTUBE_MCP_COMMAND: "youtube-uploader-mcp" }),
    ROOT,
  );
  assert.equal(partialYoutube.youtube.enabled, false);
  assert.match(partialYoutube.warnings.join("\n"), /YouTube disabled/);

  const youtubeDir = mkdtempSync(join(tmpdir(), "youtube tokens "));
  const youtubeClient = join(youtubeDir, "client secret.json");
  const youtube = loadNewsletterConfig(
    baseEnv({
      YOUTUBE_MCP_COMMAND: "C:\\Program Files\\youtube-uploader.exe",
      YOUTUBE_CLIENT_SECRET_FILE: youtubeClient,
      YOUTUBE_WORKING_DIR: youtubeDir,
      YOUTUBE_CHANNEL_ID: "UC1234567890123456789012",
    }),
    ROOT,
  );
  assert.equal(youtube.youtube.enabled, true);
  assert.deepEqual(youtube.youtube.args.slice(0, 2), [
    "-client_secret_file",
    youtubeClient,
  ]);
});

test("keeps custom state and OAuth material out of committable repository paths", () => {
  const externalDir = mkdtempSync(join(tmpdir(), "newsletter external state "));
  assert.doesNotThrow(() =>
    loadNewsletterConfig(
      baseEnv({
        NEWSLETTER_STATE_DIR: externalDir,
        AUDIO_DIR: join(externalDir, "media"),
      }),
      ROOT,
    ),
  );
  assert.throws(
    () =>
      loadNewsletterConfig(
        baseEnv({ NEWSLETTER_STATE_DIR: "artifacts/state" }),
        ROOT,
      ),
    /NEWSLETTER_STATE_DIR/,
  );
  assert.throws(
    () => loadNewsletterConfig(baseEnv({ AUDIO_DIR: "generated-media" }), ROOT),
    /AUDIO_DIR/,
  );
  assert.throws(
    () =>
      loadNewsletterConfig(
        baseEnv({
          YOUTUBE_MCP_COMMAND: "youtube-uploader-mcp",
          YOUTUBE_CLIENT_SECRET_FILE: "secrets/client_secret.json",
          YOUTUBE_WORKING_DIR: externalDir,
          YOUTUBE_CHANNEL_ID: "UC1234567890123456789012",
        }),
        ROOT,
      ),
    /YOUTUBE_CLIENT_SECRET_FILE/,
  );
});

test("escapes untrusted summary content before applying safe markdown", () => {
  assert.equal(
    escapeHtml('<script>alert("x")</script>'),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;",
  );
  const html = markdownToHtml(
    "## News\n\n* <img src=x onerror=alert(1)>\n\n**safe**",
  );
  assert.match(html, /<h2>News<\/h2>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<strong>safe<\/strong>/);
});

test("patches only allowlisted env values while preserving comments and unknown entries", () => {
  const original = [
    "# keep this comment",
    'RECIPIENT_EMAIL="old@example.com" # test recipient',
    "UNKNOWN_SETTING=leave-me",
    "",
  ].join("\n");
  const patched = patchEnvText(
    original,
    { RECIPIENT_EMAIL: "new@example.com", GMAIL_LABELS: "daily news" },
    DASHBOARD_EDITABLE_KEYS,
  );
  assert.match(patched, /^# keep this comment/m);
  assert.match(patched, /RECIPIENT_EMAIL="new@example.com" # test recipient/);
  assert.match(patched, /^UNKNOWN_SETTING=leave-me$/m);
  assert.match(patched, /GMAIL_LABELS="daily news"/);
  assert.throws(
    () =>
      patchEnvText(original, { PATH: "/tmp/evil" }, DASHBOARD_EDITABLE_KEYS),
    /not editable/,
  );
  assert.throws(
    () =>
      patchEnvText(
        original,
        { RECIPIENT_EMAIL: "bad\nvalue" },
        DASHBOARD_EDITABLE_KEYS,
      ),
    /invalid value/,
  );
});

test("confines media to generated regular-file names inside the configured directory", async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), "newsletter media "));
  writeFileSync(join(mediaDir, "newsletter-2026-07-23.m4a"), "audio");
  assert.equal(
    await resolveMediaPath(mediaDir, ["newsletter-2026-07-23.m4a"]),
    join(realpathSync(mediaDir), "newsletter-2026-07-23.m4a"),
  );
  await assert.rejects(
    resolveMediaPath(mediaDir, ["..", "secret.txt"]),
    /media path/,
  );
  await assert.rejects(
    resolveMediaPath(mediaDir, ["newsletter-2026-07-23.txt"]),
    /media path/,
  );
  await assert.rejects(
    resolveMediaPath(mediaDir, ["nested", "newsletter-2026-07-23.mp4"]),
    /media path/,
  );
});

test("redacts private newsletter text from command logs", () => {
  assert.deepEqual(
    redactCommandArgs([
      "source",
      "add",
      "id",
      "--text",
      "private body",
      "--title",
      "Subject",
      "--url",
      "https://example.com/private?token=secret",
    ]),
    [
      "source",
      "add",
      "id",
      "--text",
      "<redacted>",
      "--title",
      "Subject",
      "--url",
      "<redacted>",
    ],
  );
  assert.equal(
    redactSensitiveText(
      'error access_token=secret-value "refresh_token":"also-secret"',
    ),
    'error access_token=<redacted> "refresh_token":"<redacted>"',
  );
});

test("fails empty Gmail searches for a later scheduled retry and refuses the safety limit", () => {
  assert.equal(assertCompleteNewsletterSet(1, "2026-07-23"), 1);
  assert.throws(
    () => assertCompleteNewsletterSet(0, "2026-07-23"),
    /No newsletters found for 2026-07-23/,
  );
  assert.throws(
    () => assertCompleteNewsletterSet(500, "2026-07-23"),
    /500-message safety limit/,
  );
});
