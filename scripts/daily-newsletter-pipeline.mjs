#!/usr/bin/env node

import { execFileSync } from "child_process";
import { resolve } from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  ROOT_DIR,
  MAX_NEWSLETTERS_PER_DAY,
  assertCompleteNewsletterSet,
  assertRequiredPipelineConfig,
  dateRange,
  ensureDir,
  escapeHtml,
  gmailLabelQuery,
  loadRootEnv,
  mediaBaseName,
  parsePipelineConfig,
  redactCommandArgs,
  renderMarkdownToSafeHtml,
  getNewsletterDateInfo,
} from "./newsletter-common.mjs";

loadRootEnv();
const config = parsePipelineConfig(process.env);
assertRequiredPipelineConfig(config);

function parseArgs(argv) {
  const options = { today: false, check: false, date: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--today") options.today = true;
    else if (argument === "--check") options.check = true;
    else if (argument === "--date") {
      options.date = argv[index + 1] || "";
      dateRange(options.date);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function logMessage(message, ...rest) {
  console.log(message, ...rest);
}

function nlm(args, timeoutMs = 120_000) {
  const printable = redactCommandArgs(args)
    .map((argument) => JSON.stringify(argument))
    .join(" ");
  logMessage(`[nlm] ${printable}`);
  try {
    return execFileSync("nlm", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`nlm ${args.slice(0, 2).join(" ")} failed.`);
  }
}

function runRclone(args, timeoutMs = 300_000) {
  try {
    return execFileSync("rclone", args, {
      cwd: ROOT_DIR,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`rclone ${args[0] || "command"} failed.`);
  }
}

function htmlToText(str) {
  if (!/<!DOCTYPE|<html|<body|<div|<table/i.test(str)) return str;
  return str
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ( $1 )")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractArticleUrl(text) {
  return (
    text.match(/https:\/\/www\.[^\s"<>)]*(?:\/p\/|\/cp\/)\d+/)?.[0] || null
  );
}

function isHollowBody(text) {
  return (
    text
      .replace(/https?:\/\/\S+/g, "")
      .replace(
        /^(Unsubscribe|View this|Read online|You're receiving|Manage preferences).*$/gim,
        "",
      )
      .replace(/\s+/g, " ")
      .trim().length < 200
  );
}

function parseSearchResults(raw) {
  const text = raw?._raw || raw?.text || "";
  return text
    .split(/^ID: /m)
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      return {
        id: lines[0]?.trim(),
        subject:
          lines
            .find((line) => line.startsWith("Subject:"))
            ?.replace("Subject: ", "") || "",
      };
    })
    .filter((entry) => entry.id);
}

function parseEmailBody(raw) {
  const text = raw?._raw || raw?.text || "";
  const bodyStart = text.indexOf("\n\n");
  return {
    subject: text.match(/^Subject: (.+)$/m)?.[1] || "Newsletter",
    body: bodyStart > -1 ? text.slice(bodyStart + 2) : text,
  };
}

function buildHtmlEmail(
  newsletterDate,
  summaryHtml,
  audioLink,
  videoLink,
  sourceCount,
) {
  const buttons = [
    audioLink
      ? `<a href="${escapeHtml(audioLink)}" style="display:inline-block;padding:12px 24px;background:#0f766e;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;margin-right:12px;">Listen</a>`
      : "",
    videoLink
      ? `<a href="${escapeHtml(videoLink)}" style="display:inline-block;padding:12px 24px;background:#1d4ed8;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Watch</a>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0;background:#f4f4f5;"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="padding:28px 36px;background:linear-gradient(135deg,#134e4a,#155e75);color:#ffffff;">
<h1 style="margin:0;font-size:24px;">Daily Newsletter Digest</h1>
<p style="margin:8px 0 0;color:#ccfbf1;">${escapeHtml(newsletterDate)} · ${sourceCount} source(s)</p>
</td></tr>
${buttons ? `<tr><td style="padding:20px 36px 0;text-align:center;">${buttons}</td></tr>` : ""}
<tr><td style="padding:24px 36px;color:#18181b;font-size:15px;line-height:1.7;">
${summaryHtml
  .replace(
    /<h3>(.*?)<\/h3>/g,
    `<div style="margin:24px 0 12px;padding:12px 16px;background:#f0fdfa;border-left:4px solid #0f766e;border-radius:0 8px 8px 0;"><h3 style="margin:0;color:#134e4a;font-size:16px;">$1</h3></div>`,
  )
  .replace(
    /<h2>(.*?)<\/h2>/g,
    `<div style="margin:28px 0 14px;padding:14px 18px;background:#eff6ff;border-left:4px solid #2563eb;border-radius:0 8px 8px 0;"><h2 style="margin:0;color:#1e3a8a;font-size:18px;">$1</h2></div>`,
  )
  .replace(/<ul>/g, `<ul style="padding-left:20px;margin:8px 0;">`)
  .replace(/<li>/g, `<li style="margin:6px 0;color:#3f3f46;">`)
  .replace(/<strong>/g, `<strong style="color:#09090b;">`)
  .replace(/<sup>/g, `<sup style="color:#71717a;font-size:11px;">`)
  .replace(
    /<hr>/g,
    `<hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0;">`,
  )}
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function deleteNotebookSources(notebookId) {
  if (!config.notebookResetConfirmed) {
    throw new Error("Notebook reset is not confirmed.");
  }
  const existingIds = nlm(["source", "list", notebookId, "--quiet"])
    .split("\n")
    .filter(Boolean);
  if (!existingIds.length) return;
  logMessage(`[pipeline] Deleting ${existingIds.length} old source(s)...`);
  for (let index = 0; index < existingIds.length; index += 10) {
    nlm([
      "source",
      "delete",
      ...existingIds.slice(index, index + 10),
      "--confirm",
    ]);
  }
}

function deleteAllArtifacts(notebookId) {
  if (!config.notebookResetConfirmed) {
    throw new Error("Notebook reset is not confirmed.");
  }
  const artifacts = JSON.parse(nlm(["studio", "status", notebookId, "--json"]));
  if (!Array.isArray(artifacts) || artifacts.length === 0) return;
  logMessage(`[pipeline] Deleting ${artifacts.length} old artifact(s)...`);
  for (const artifact of artifacts) {
    nlm([
      "studio",
      "delete",
      notebookId,
      artifact.artifact_id || artifact.id,
      "--confirm",
    ]);
  }
}

async function waitForArtifact(notebookId, artifactId, timeoutMs = 1_800_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const payload = JSON.parse(
      nlm([
        "studio",
        "status",
        notebookId,
        "--artifact-id",
        artifactId,
        "--json",
      ]),
    );
    const status = Array.isArray(payload)
      ? payload[0]?.status
      : payload?.status;
    if (status === "completed") return;
    logMessage(
      `[pipeline] Waiting for artifact ${artifactId}... (${status || "pending"})`,
    );
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 15_000));
  }
  throw new Error(
    `Artifact ${artifactId} did not complete within ${timeoutMs / 1000}s.`,
  );
}

async function connectMcp(command, args) {
  const transport = new StdioClientTransport({
    command,
    args,
    cwd: ROOT_DIR,
    stderr: "ignore",
  });
  const client = new Client({ name: "newsletter-pipeline", version: "2.0.0" });
  await client.connect(transport);
  return client;
}

async function callTool(client, name, args, timeoutMs = 120_000) {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: timeoutMs,
    resetTimeoutOnProgress: true,
  });
  if (result.isError) throw new Error(`${name} failed.`);
  const text = result.content?.[0]?.text;
  if (!text) return result.content;
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

function uploadToDrive(localPath, remoteName) {
  const destination = `${config.driveRemote}:${config.driveFolder}/${remoteName}`;
  logMessage(`[drive] Uploading ${remoteName}...`);
  runRclone(["copyto", localPath, destination]);
  const link = runRclone(["link", destination], 30_000);
  logMessage(`[drive] Link created.`);
  return link;
}

async function generateAudioAndVideo(notebookId, newsletterDate) {
  ensureDir(config.audioDir);
  let audioPath = null;
  let videoPath = null;

  try {
    deleteAllArtifacts(notebookId);
  } catch (error) {
    console.error("[pipeline] Artifact cleanup failed:", error.message);
  }

  logMessage("[pipeline] Generating audio...");
  try {
    const audio = JSON.parse(
      nlm(["audio", "create", notebookId, "--confirm", "--json"], 600_000),
    );
    const artifactId = audio.artifact_id || audio.id;
    if (!artifactId)
      throw new Error("NotebookLM returned no audio artifact ID.");
    await waitForArtifact(notebookId, artifactId);
    audioPath = resolve(config.audioDir, mediaBaseName(newsletterDate, ".m4a"));
    nlm(
      ["download", "audio", notebookId, "--id", artifactId, "-o", audioPath],
      600_000,
    );
  } catch (error) {
    console.error("[pipeline] Audio failed:", error.message);
  }

  logMessage("[pipeline] Generating video...");
  try {
    const video = JSON.parse(
      nlm(["video", "create", notebookId, "--confirm", "--json"], 600_000),
    );
    const artifactId = video.artifact_id || video.id;
    if (!artifactId)
      throw new Error("NotebookLM returned no video artifact ID.");
    await waitForArtifact(notebookId, artifactId);
    videoPath = resolve(config.audioDir, mediaBaseName(newsletterDate, ".mp4"));
    nlm(
      ["download", "video", notebookId, "--id", artifactId, "-o", videoPath],
      600_000,
    );
  } catch (error) {
    console.error("[pipeline] Video failed:", error.message);
  }

  return { audioPath, videoPath };
}

async function checkAuthentication(dateInfo) {
  logMessage("[check] Verifying NotebookLM authentication...");
  nlm(["login", "--check"]);
  nlm(["notebook", "get", config.notebookId, "--json"]);

  logMessage("[check] Verifying Gmail with a read-only label search...");
  const gmail = await connectMcp(config.gmailCommand, config.gmailArgs);
  try {
    await callTool(gmail, "search_emails", {
      query: `${gmailLabelQuery(config.gmailLabel)} after:${dateInfo.queryAfter} before:${dateInfo.queryBefore}`,
      maxResults: 1,
    });
  } finally {
    await gmail.close().catch(() => {});
  }

  if (config.driveEnabled) {
    logMessage("[check] Verifying optional Drive remote read-only...");
    runRclone(["lsd", `${config.driveRemote}:`], 30_000);
  }

  if (config.youtubeEnabled) {
    logMessage(
      "[check] Verifying optional YouTube channel access read-only...",
    );
    const youtube = await connectMcp(config.youtubeCommand, config.youtubeArgs);
    try {
      await callTool(youtube, "channels", {});
    } finally {
      await youtube.close().catch(() => {});
    }
  }

  logMessage("[check] All configured authentication checks passed.");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const dateInfo = getNewsletterDateInfo({
    today: options.today,
    date: options.date || undefined,
  });
  const newsletterDate = dateInfo.newsletterDate;

  for (const warning of config.warnings) console.error(`[config] ${warning}`);
  if (options.check) {
    await checkAuthentication(dateInfo);
    return;
  }

  logMessage(`[pipeline] Fetching newsletters for ${newsletterDate}`);

  ensureDir(config.logsDir);
  ensureDir(config.historyDir);
  ensureDir(config.audioDir);

  let gmail;
  try {
    gmail = await connectMcp(config.gmailCommand, config.gmailArgs);

    const searchResult = await callTool(gmail, "search_emails", {
      query: `${gmailLabelQuery(config.gmailLabel)} after:${dateInfo.queryAfter} before:${dateInfo.queryBefore}`,
      maxResults: MAX_NEWSLETTERS_PER_DAY,
    });

    const emails = parseSearchResults(searchResult);
    assertCompleteNewsletterSet(emails.length, newsletterDate);

    logMessage(`[pipeline] Found ${emails.length} newsletter(s)`);

    const bodies = [];
    for (const email of emails) {
      const detail = await callTool(gmail, "read_email", {
        messageId: email.id,
      });
      const parsed = parseEmailBody(detail);
      bodies.push({
        subject: parsed.subject || email.subject || "Newsletter",
        body: htmlToText(parsed.body),
        rawBody: parsed.body,
      });
    }

    deleteNotebookSources(config.notebookId);

    let addedSources = 0;
    for (const [index, { subject, body, rawBody }] of bodies.entries()) {
      if (!body) continue;
      const articleUrl = isHollowBody(body) ? extractArticleUrl(rawBody) : null;
      logMessage(
        `[pipeline] Adding source ${index + 1}/${bodies.length}${articleUrl ? " (url)" : ""}`,
      );
      try {
        if (articleUrl) {
          nlm(
            ["source", "add", config.notebookId, "--url", articleUrl, "--wait"],
            700_000,
          );
        } else {
          nlm(
            [
              "source",
              "add",
              config.notebookId,
              "--text",
              body,
              "--title",
              subject,
              "--wait",
            ],
            700_000,
          );
        }
        addedSources += 1;
      } catch (error) {
        console.error(
          `[pipeline] Failed to add source ${index + 1}:`,
          error.message,
        );
      }
    }
    if (addedSources === 0)
      throw new Error("No newsletter sources could be added to NotebookLM.");

    let summary = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const raw = nlm(
          [
            "notebook",
            "query",
            config.notebookId,
            "Summarize all of the key points from every newsletter source added for this digest date. Nothing should be missed. Group by topic.",
            "--json",
          ],
          300_000,
        );
        try {
          const parsed = JSON.parse(raw);
          summary = parsed.answer || parsed.response || raw;
        } catch {
          summary = raw;
        }
        break;
      } catch (error) {
        console.error(
          `[pipeline] Query attempt ${attempt}/3 failed:`,
          error.message,
        );
        if (attempt < 3) {
          logMessage("[pipeline] Waiting 30s for indexing...");
          await new Promise((resolvePromise) =>
            setTimeout(resolvePromise, 30_000),
          );
        }
      }
    }

    if (!summary) {
      summary =
        "Summary could not be generated. Check the dedicated notebook directly.";
    }

    const { audioPath, videoPath } = await generateAudioAndVideo(
      config.notebookId,
      newsletterDate,
    );

    let audioLink = null;
    if (audioPath && config.driveEnabled) {
      try {
        audioLink = uploadToDrive(
          audioPath,
          mediaBaseName(newsletterDate, ".m4a"),
        );
      } catch (error) {
        console.error("[pipeline] Drive upload failed:", error.message);
      }
    }

    let videoLink = null;
    if (videoPath && config.youtubeEnabled) {
      let youtube;
      try {
        youtube = await connectMcp(config.youtubeCommand, config.youtubeArgs);
        const uploadResult = await callTool(
          youtube,
          "upload_video",
          {
            file_path: videoPath,
            title: `Newsletter Digest - ${newsletterDate}`,
            description: `Daily newsletter digest for ${newsletterDate}.`,
            tags: "newsletter,digest,daily",
            category_id: "22",
            channel_id: config.youtubeChannelId,
            status: "unlisted",
          },
          600_000,
        );
        const videoId = uploadResult?.video_id || uploadResult?.id;
        if (videoId) {
          videoLink = `https://youtube.com/watch?v=${videoId}`;
          logMessage("[youtube] Upload complete.");
        }
      } catch (error) {
        console.error("[pipeline] YouTube upload failed:", error.message);
      } finally {
        await youtube?.close().catch(() => {});
      }
    }

    const summaryHtml = renderMarkdownToSafeHtml(summary);
    const htmlBody = buildHtmlEmail(
      newsletterDate,
      summaryHtml,
      audioLink,
      videoLink,
      bodies.length,
    );
    const plainBody = [
      `Daily Newsletter Digest - ${newsletterDate}`,
      "=".repeat(36),
      "",
      summary,
      "",
      "---",
      `Sources processed: ${bodies.length}`,
      audioLink
        ? `Audio: ${audioLink}`
        : "Audio: not configured or generation failed",
      videoLink
        ? `Video: ${videoLink}`
        : "Video: not configured or generation failed",
    ].join("\n");

    await callTool(gmail, "send_email", {
      to: config.recipients,
      subject: `Newsletter Digest - ${newsletterDate}`,
      body: plainBody,
      htmlBody,
      mimeType: "multipart/alternative",
    });

    logMessage("[pipeline] Done.");
  } finally {
    await gmail?.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error("[pipeline] FATAL:", error);
  process.exit(1);
});
