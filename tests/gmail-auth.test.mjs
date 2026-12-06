import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { authorizeGmail } from "../scripts/gmail-auth.mjs";

test(
  "Gmail authorization binds the callback and token exchange to the current consent",
  { timeout: 5000 },
  async () => {
    const client = { client_id: "fixture", client_secret: "fixture-secret" };
    let notifyConsent;
    const consent = new Promise((resolve) => {
      notifyConsent = resolve;
    });
    let exchangeCount = 0;
    const authorization = authorizeGmail(
      client,
      notifyConsent,
      async (url, request) => {
        exchangeCount += 1;
        assert.equal(url, "https://oauth2.googleapis.com/token");
        assert.equal(request.method, "POST");
        const body = request.body;
        const params = new URL(await consent).searchParams;
        assert.equal(body.get("code"), "fixture-code");
        assert.equal(body.get("redirect_uri"), params.get("redirect_uri"));
        assert.equal(
          createHash("sha256")
            .update(body.get("code_verifier"))
            .digest("base64url"),
          params.get("code_challenge"),
        );
        return Response.json({
          access_token: "fake-access",
          refresh_token: "fake-refresh",
          expires_in: 3600,
        });
      },
    );
    const url = new URL(await Promise.race([consent, authorization]));
    assert.equal(url.origin, "https://accounts.google.com");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.match(
      url.searchParams.get("scope"),
      /gmail\.readonly .*gmail\.send$/,
    );

    const callback = new URL(url.searchParams.get("redirect_uri"));
    assert.equal(callback.hostname, "127.0.0.1");
    callback.searchParams.set("code", "wrong-code");
    callback.searchParams.set("state", "wrong-state");
    assert.equal((await fetch(callback)).status, 400);
    assert.equal(exchangeCount, 0);

    callback.searchParams.set("code", "fixture-code");
    callback.searchParams.set("state", url.searchParams.get("state"));
    assert.equal((await fetch(callback)).status, 200);

    const credentials = await authorization;
    assert.equal(credentials.refresh_token, "fake-refresh");
    assert.equal(exchangeCount, 1);
  },
);
