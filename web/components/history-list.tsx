"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

interface HistoryEntry {
  date: string;
  status: "done" | "failed";
  audioFile?: string;
  hasVideo: boolean;
}

export function HistoryList() {
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/history")
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok)
          throw new Error(body.error || "Could not load history.");
        setHistory(body);
      })
      .catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "Could not load history.",
        ),
      );
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Past Digests</CardTitle>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No history found.</p>
        ) : (
          <div className="space-y-3">
            {history.map((entry) => (
              <div
                key={entry.date}
                className="flex items-center justify-between border-b pb-2 last:border-0"
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-mono">{entry.date}</span>
                  <Badge
                    variant={
                      entry.status === "done" ? "secondary" : "destructive"
                    }
                  >
                    {entry.status === "done" ? "Done" : "Failed"}
                  </Badge>
                </div>
                <div className="flex gap-2">
                  {entry.audioFile && (
                    <a href={`/api/media/${entry.audioFile}`}>
                      <Badge variant="secondary">Audio</Badge>
                    </a>
                  )}
                  {entry.hasVideo && (
                    <a href={`/api/media/newsletter-${entry.date}.mp4`}>
                      <Badge variant="secondary">Video</Badge>
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
