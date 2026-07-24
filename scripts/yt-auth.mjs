#!/usr/bin/env node

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { extname, resolve } from "node:path";
import {
  ROOT_DIR,
  assertMatchingOAuthRedirectUri,
  assertSafeConfiguredPaths,
  ensureDir,
  loadRootEnv,
  parseOAuthClientRedirectUri,
  parsePipelineConfig,
  parseYouTubeHelperArgs,
} from "./newsletter-common.mjs";

loadRootEnv();

const options = parseYouTubeHelperArgs(process.argv.slice(2));

const command = process.env.YOUTUBE_MCP_COMMAND?.trim();
const clientSecretFile = process.env.YOUTUBE_CLIENT_SECRET_FILE?.trim();
const workingDir = process.env.YOUTUBE_WORKING_DIR?.trim();
if (!command || !clientSecretFile || !workingDir) {
  throw new Error(
    "YOUTUBE_MCP_COMMAND, YOUTUBE_CLIENT_SECRET_FILE, and YOUTUBE_WORKING_DIR are required.",
  );
}

const config = parsePipelineConfig(process.env);
assertSafeConfiguredPaths(config);
const youtubeArgs = config.youtubeArgs;
const resolvedWorkingDir = youtubeArgs[3];
ensureDir(resolvedWorkingDir);
const redirectUri = parseOAuthClientRedirectUri(
  readFileSync(youtubeArgs[1], "utf8"),
);
const redirectStateFile = resolve(
  resolvedWorkingDir,
  "newsletter-oauth-redirect-uri",
);
const transport = new StdioClientTransport({
  command,
  args: youtubeArgs,
  cwd: ROOT_DIR,
  stderr: "ignore",
});
const client = new Client({
  name: "newsletter-youtube-auth",
  version: "2.0.0",
});

function textContent(result) {
  return (result.content || [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

function redactTokens(value) {
  return value
    .replace(
      /("(?:access_token|refresh_token|client_secret|token)"\s*:\s*")[^"]+/gi,
      "$1<redacted>",
    )
    .replace(
      /((?:access_token|refresh_token|client_secret|token)=)[^&\s]+/gi,
      "$1<redacted>",
    );
}

try {
  await client.connect(transport);
  if (options.mode === "authenticate") {
    const result = await client.callTool({
      name: "authenticate",
      arguments: { redirect_uri: redirectUri },
    });
    if (result.isError)
      throw new Error(
        redactTokens(textContent(result)) || "Authentication failed.",
      );
    writeFileSync(redirectStateFile, redirectUri, {
      encoding: "utf8",
      mode: 0o600,
    });
    console.log(
      "Open this URL, authorize the intended YouTube account, then rerun with the code:\n",
    );
    console.log(redactTokens(textContent(result)));
    console.log('\nUsage: npm run newsletter:youtube-auth -- "<CODE>"');
  } else if (options.mode === "code") {
    if (!existsSync(redirectStateFile)) {
      throw new Error(
        "Start YouTube OAuth with npm run newsletter:youtube-auth first.",
      );
    }
    assertMatchingOAuthRedirectUri(
      readFileSync(redirectStateFile, "utf8"),
      redirectUri,
    );
    const result = await client.callTool({
      name: "accesstoken",
      arguments: { code: options.code },
    });
    if (result.isError)
      throw new Error(
        redactTokens(textContent(result)) || "Token exchange failed.",
      );

    const channels = await client.callTool({ name: "channels", arguments: {} });
    if (channels.isError)
      throw new Error("Credentials were saved, but channel discovery failed.");
    console.log(`YouTube credentials saved under: ${resolvedWorkingDir}`);
    console.log(
      "Authenticated channels (copy the intended channel ID to YOUTUBE_CHANNEL_ID):\n",
    );
    console.log(redactTokens(textContent(channels)));
  } else {
    const channelId = process.env.YOUTUBE_CHANNEL_ID?.trim();
    if (!channelId || !/^UC[A-Za-z0-9_-]{20,}$/.test(channelId)) {
      throw new Error("Set a valid YOUTUBE_CHANNEL_ID before the test upload.");
    }
    const requested = resolve(options.file);
    const requestedStats = lstatSync(requested);
    if (
      !requestedStats.isFile() ||
      requestedStats.isSymbolicLink() ||
      extname(requested).toLowerCase() !== ".mp4" ||
      requestedStats.size === 0 ||
      requestedStats.size > 250 * 1024 * 1024
    ) {
      throw new Error(
        "The test upload must be a regular MP4 file no larger than 250 MB.",
      );
    }
    const result = await client.callTool({
      name: "upload_video",
      arguments: {
        file_path: realpathSync(requested),
        title: `Newsletter Pipeline OAuth Check - ${new Date().toISOString().slice(0, 10)}`,
        description:
          "Disposable unlisted upload used to verify newsletter pipeline OAuth.",
        tags: "newsletter,oauth,test",
        category_id: "22",
        channel_id: channelId,
        status: "unlisted",
      },
    });
    if (result.isError)
      throw new Error(redactTokens(textContent(result)) || "Upload failed.");
    console.log(
      "Unlisted test upload complete. Confirm its channel, then delete it in Studio:\n",
    );
    console.log(redactTokens(textContent(result)));
  }
} finally {
  await client.close().catch(() => {});
}
