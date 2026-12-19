"use client";

import { useState } from "react";
import { BarChart3, Calendar, FolderKanban, Home, Inbox, Settings, Users } from "lucide-react";
import CollapsibleSidebar from "@/components/ui/collapsible-sidebar";

export default function Demo() {
  const [active, setActive] = useState("Home");
  return (
    <div className="flex h-svh w-full bg-background">
      <CollapsibleSidebar
        active={active}
        onSelect={setActive}
        brand={<span className="pl-1.5 text-lg font-semibold whitespace-nowrap">Acme</span>}
        sections={[
          {
            links: [
              { label: "Home", icon: Home },
              { label: "Inbox", icon: Inbox, badge: "4" },
              { label: "Calendar", icon: Calendar },
            ],
          },
          {
            title: "Workspace",
            links: [
              { label: "Projects", icon: FolderKanban },
              { label: "Reports", icon: BarChart3 },
              { label: "Team", icon: Users },
            ],
          },
        ]}
        footer={
          <button type="button" className="flex h-9 w-full items-center gap-3 rounded-lg px-2.5 text-sm text-muted-foreground hover:bg-muted">
            <Settings className="size-[18px] shrink-0" />
            <span className="truncate">Settings</span>
          </button>
        }
      />
      <main className="flex-1 p-8">
        <h1 className="text-2xl font-semibold">{active}</h1>
        <p className="mt-2 text-muted-foreground">Use the button at the top of the sidebar to collapse it to icons.</p>
      </main>
    </div>
  );
}
