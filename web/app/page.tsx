"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusCard } from "@/components/status-card";
import { LogViewer } from "@/components/log-viewer";
import { HistoryList } from "@/components/history-list";
import { SettingsForm } from "@/components/settings-form";

export default function Home() {
  return (
    <main className="flex-1 p-6 max-w-5xl mx-auto w-full">
      <h1 className="text-2xl font-semibold mb-6">Newsletter Pipeline</h1>
      <Tabs defaultValue="status">
        <TabsList>
          <TabsTrigger value="status">Status</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="status" className="mt-4">
          <StatusCard />
        </TabsContent>
        <TabsContent value="logs" className="mt-4">
          <LogViewer />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          <HistoryList />
        </TabsContent>
        <TabsContent value="settings" className="mt-4">
          <SettingsForm />
        </TabsContent>
      </Tabs>
    </main>
  );
}
