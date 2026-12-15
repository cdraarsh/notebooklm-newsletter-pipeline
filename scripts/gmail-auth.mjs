#!/usr/bin/env node

import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const host = "127.0.0.1";
const callbackPath = "/oauth2callback";
const scopes = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
];

export async function authorizeGmail(client, showConsentUrl, exchange = fetch) {
  if (!client?.client_id || !client?.client_secret) {
    throw new Error("Use the credentials file for a Google OAuth Desktop app.");
  }

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const server = createServer();
  server.listen({ host, port: 0 });
  await once(server, "listening");

  try {
    const authority = `${host}:${server.address().port}`;
    const redirectUri = `http://${authority}${callbackPath}`;
    const timeout = AbortSignal.timeout(5 * 60_000);
    const code = await new Promise((accept, reject) => {
      timeout.addEventListener(
        "abort",
        () => reject(new Error("Gmail consent expired.")),
        { once: true },
      );
      let handled = false;
      server.on("request", (request, response) => {
        response.setHeader("Content-Type", "text/plain; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        const path = request.url;
        if (
          !path?.startsWith(`${callbackPath}?`) ||
          !URL.canParse(path, redirectUri) ||
          handled ||
          request.method !== "GET" ||
          request.headers.host !== authority
        ) {
          response
            .writeHead(404)
            .end("This path does not handle authorization.");
          return;
        }
        const url = new URL(path, redirectUri);
        if (
          url.origin !== `http://${authority}` ||
          url.pathname !== callbackPath
        ) {
          response
            .writeHead(404)
            .end("This path does not handle authorization.");
          return;
        }
        const states = url.searchParams.getAll("state");
        const codes = url.searchParams.getAll("code");
        if (states.length !== 1 || states[0] !== state) {
          response.writeHead(400).end("Invalid authorization state.");
          return;
        }
        handled = true;
        if (url.searchParams.has("error") || codes.length !== 1 || !codes[0]) {
          response.writeHead(400).end("Gmail authorization did not complete.");
          reject(new Error("Gmail authorization did not complete."));
          return;
        }
        response.end(
          "Consent received. Check the terminal for the final result.",
        );
        accept(codes[0]);
      });
      const consent = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      consent.search = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: scopes.join(" "),
        access_type: "offline",
        prompt: "consent",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      }).toString();
      showConsentUrl(consent.href);
    });

    const response = await exchange("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: client.client_id,
        client_secret: client.client_secret,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error("Google rejected the Gmail token exchange.");
    }
    const tokens = await response.json();
    if (
      !tokens.refresh_token ||
      !tokens.access_token ||
      !Number.isFinite(tokens.expires_in) ||
      tokens.expires_in <= 0
    ) {
      throw new Error("Google did not return usable Gmail credentials.");
    }
    return {
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expiry_date: Date.now() + tokens.expires_in * 1000,
      scope: tokens.scope,
      token_type: tokens.token_type,
    };
  } finally {
    server.close();
  }
}

async function main() {
  const dir = join(homedir(), ".gmail-mcp");
  const clientFile = join(dir, "gcp-oauth.keys.json");
  const credentialsFile = join(dir, "credentials.json");
  const temporaryFile = `${credentialsFile}.${randomBytes(12).toString("hex")}.tmp`;
  const client = JSON.parse(readFileSync(clientFile, "utf8")).installed;
  const tokens = await authorizeGmail(client, (url) => {
    console.log(
      "Open this Google consent URL in a browser on the same machine.",
    );
    console.log(url);
  });
  try {
    writeFileSync(temporaryFile, JSON.stringify(tokens), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporaryFile, credentialsFile);
  } finally {
    rmSync(temporaryFile, { force: true });
  }
  console.log("Gmail credentials saved outside the repository.");
}

if (
  process.argv[1] &&
  realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`[gmail-auth] ${error.message}`);
    process.exitCode = 1;
  });
}
