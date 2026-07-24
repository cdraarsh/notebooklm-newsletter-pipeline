"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface Status {
  state: "running" | "done" | "failed" | "pending";
  date: string;
  audioFile?: string;
  videoFile?: string;
  logTail?: string;
}

const badgeVariant: Record<
  string,
  "default" | "secondary" | "destructive" | "outline"
> = {
  running: "default",
  done: "secondary",
  failed: "destructive",
  pending: "outline",
};

export function StatusCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [triggering, setTriggering] = useState(false);
  const [error, setError] = useState("");

  async function fetchStatus() {
    const res = await fetch("/api/status");
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Could not load status.");
    setStatus(body);
  }

  useEffect(() => {
    const refresh = () => {
      void fetchStatus().catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "Could not load status.",
        ),
      );
    };
    const initial = setTimeout(refresh, 0);
    const interval = setInterval(refresh, 5000);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, []);

  async function handleTrigger(today = false, force = false) {
    setTriggering(true);
    setError("");
    try {
      const response = await fetch("/api/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ today, force }),
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error || "Could not start pipeline.");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await fetchStatus();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not start pipeline.",
      );
    } finally {
      setTriggering(false);
    }
  }

  if (!status) {
    return (
      <Card>
        <CardContent className="p-6">Loading...</CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-lg">Scheduled Digest</CardTitle>
          <Badge variant={badgeVariant[status.state]}>{status.state}</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Newsletter date: {status.date}
          </p>

          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => handleTrigger(false)}
              disabled={triggering || status.state === "running"}
              size="sm"
            >
              {status.state === "running" ? "Running..." : "Run Scheduled Date"}
            </Button>
            <Button
              onClick={() => handleTrigger(true)}
              disabled={triggering || status.state === "running"}
              size="sm"
              variant="secondary"
            >
              Run Today
            </Button>
            <Button
              onClick={() => handleTrigger(false, true)}
              disabled={triggering || status.state === "running"}
              size="sm"
              variant="outline"
            >
              Force Re-run
            </Button>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </CardContent>
      </Card>

      {status.audioFile && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Audio</CardTitle>
          </CardHeader>
          <CardContent>
            <audio
              controls
              className="w-full"
              src={`/api/media/${status.audioFile}`}
            />
          </CardContent>
        </Card>
      )}

      {status.videoFile && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Video</CardTitle>
          </CardHeader>
          <CardContent>
            <video
              controls
              className="w-full rounded"
              src={`/api/media/${status.videoFile}`}
            />
          </CardContent>
        </Card>
      )}

      {status.logTail && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Recent Activity
            </CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="text-xs font-mono whitespace-pre-wrap text-muted-foreground max-h-48 overflow-auto">
              {status.logTail}
            </pre>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
