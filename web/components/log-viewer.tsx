"use client";

import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";

export function LogViewer() {
  const [log, setLog] = useState("");
  const [streaming, setStreaming] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  async function fetchLogs() {
    const res = await fetch("/api/logs?lines=200");
    const data = await res.json();
    setLog(data.log);
  }

  function startStream() {
    setStreaming(true);
    const eventSource = new EventSource("/api/trigger");
    eventSource.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (typeof data === "string") {
        setLog((prev) => prev + data);
      } else if (data.done) {
        eventSource.close();
        setStreaming(false);
      }
    };
    eventSource.onerror = () => {
      eventSource.close();
      setStreaming(false);
    };
  }

  useEffect(() => {
    void fetch("/api/logs?lines=200")
      .then((res) => res.json())
      .then((data) => setLog(data.log));
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [log]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-lg">Pipeline Logs</CardTitle>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={fetchLogs}>
            Refresh
          </Button>
          <Button size="sm" onClick={startStream} disabled={streaming}>
            {streaming ? "Streaming..." : "Live Tail"}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <ScrollArea className="h-[500px] w-full rounded border" ref={scrollRef}>
          <pre className="p-4 text-xs font-mono whitespace-pre-wrap">
            {log || "No logs available."}
          </pre>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}
