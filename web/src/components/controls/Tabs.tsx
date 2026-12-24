import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

/** Tabs that switch panels on the same page. The page-level sections of Settings are routes and stay links; these are for one card. */
export function Tabs({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: ReactNode }) {
  return (
    <BaseTabs.Root value={value} onValueChange={(next: unknown) => onValueChange(String(next))} className="control-tabs">
      {children}
    </BaseTabs.Root>
  );
}

export function TabsList({ children, "aria-label": label }: { children: ReactNode; "aria-label"?: string }) {
  return <BaseTabs.List className="tabs-list" aria-label={label}>{children}</BaseTabs.List>;
}

export function TabsTab({ value, children }: { value: string; children: ReactNode }) {
  return <BaseTabs.Tab value={value} className="tabs-tab">{children}</BaseTabs.Tab>;
}

export function TabsPanel({ value, children }: { value: string; children: ReactNode }) {
  return <BaseTabs.Panel value={value} className="tabs-panel">{children}</BaseTabs.Panel>;
}
