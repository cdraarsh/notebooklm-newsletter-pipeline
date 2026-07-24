"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

const EDITABLE_KEYS = [
  "RECIPIENT_EMAIL",
  "NOTEBOOK_URL",
  "GMAIL_LABELS",
  "NOTEBOOK_RESET_CONFIRMED",
  "NOTEBOOK_RESET_NOTEBOOK_ID",
  "NEWSLETTER_STATE_DIR",
  "AUDIO_DIR",
  "GMAIL_MCP_COMMAND",
  "GMAIL_MCP_ARGS_JSON",
  "RCLONE_REMOTE",
  "DRIVE_FOLDER",
  "YOUTUBE_MCP_COMMAND",
  "YOUTUBE_CLIENT_SECRET_FILE",
  "YOUTUBE_WORKING_DIR",
  "YOUTUBE_CHANNEL_ID",
];

export function SettingsForm() {
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/settings")
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok)
          throw new Error(body.error || "Could not load settings.");
        setSettings(body);
      })
      .catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "Could not load settings.",
        ),
      );
  }, []);

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error || "Could not save settings.");
      setSaved(true);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save settings.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Pipeline Settings</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {EDITABLE_KEYS.map((key) => (
          <div key={key} className="space-y-1">
            <Label htmlFor={key} className="text-xs font-mono">
              {key}
            </Label>
            <Input
              id={key}
              value={settings[key] || ""}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, [key]: e.target.value }))
              }
            />
          </div>
        ))}
        <div className="flex items-center gap-3 pt-2">
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving..." : "Save"}
          </Button>
          {saved && (
            <Alert className="inline-flex w-auto py-1 px-3">
              <AlertDescription>Saved!</AlertDescription>
            </Alert>
          )}
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
