import type { Route } from "next";
import type { LucideIcon } from "lucide-react";
import {
  Archive,
  BookOpen,
  CalendarClock,
  CalendarDays,
  CalendarRange,
  Cpu,
  FolderKanban,
  Headphones,
  KanbanSquare,
  ListTodo,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Wrench
} from "lucide-react";

export type NavChild = { href: Route; label: string; icon: LucideIcon };
export type NavSection = {
  key: string;
  label: string;
  icon: LucideIcon;
  basePath: string;
  children: NavChild[];
};

export const navigationSections: NavSection[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    icon: BookOpen,
    basePath: "/dashboard",
    children: [
      { href: "/dashboard/today", label: "Today", icon: CalendarDays },
      { href: "/dashboard/weekly", label: "Weekly", icon: CalendarRange },
      { href: "/dashboard/monthly", label: "Monthly", icon: CalendarClock }
    ]
  },
  {
    key: "podcasts",
    label: "Podcasts",
    icon: Headphones,
    basePath: "/podcasts",
    children: [{ href: "/podcasts" as Route, label: "Podcasts", icon: Headphones }]
  },
  {
    key: "workspace",
    label: "Workspace",
    icon: FolderKanban,
    basePath: "/workspace",
    children: [
      { href: "/inbox/pools", label: "Pools", icon: Archive },
      { href: "/inbox/memo", label: "Memo", icon: ListTodo },
      { href: "/dashboard/tasks", label: "Tasks", icon: KanbanSquare },
      { href: "/library/artifacts", label: "Portfolio", icon: Sparkles }
    ]
  },
  {
    key: "tools",
    label: "Tools",
    icon: Wrench,
    basePath: "/tools",
    children: [{ href: "/tools/models" as Route, label: "Models", icon: Cpu }]
  },
  {
    key: "settings",
    label: "Settings",
    icon: Settings,
    basePath: "/settings",
    children: [
      { href: "/settings", label: "General", icon: Settings },
      { href: "/settings/focus-rules", label: "Focus Rules", icon: SlidersHorizontal },
      { href: "/settings/system-health" as Route, label: "System Health", icon: Settings }
    ]
  }
];

export function sectionLandingHref(section: NavSection): Route {
  return section.children[0].href;
}

export function findSectionByPath(pathname: string): NavSection | undefined {
  // 1. Cross-path child match first (longest href wins), so /dashboard/tasks -> Workspace
  //    and /inbox/pools -> Workspace and /library/artifacts -> Workspace.
  const childMatches: Array<{ section: NavSection; hrefLen: number }> = [];
  for (const section of navigationSections) {
    for (const child of section.children) {
      const href = String(child.href);
      if (pathname === href || (href !== "/" && pathname.startsWith(`${href}/`))) {
        childMatches.push({ section, hrefLen: href.length });
      }
    }
  }
  if (childMatches.length > 0) {
    childMatches.sort((a, b) => b.hrefLen - a.hrefLen);
    return childMatches[0].section;
  }

  // 2. Base path fallback (covers legacy direct URLs like /inbox/today or /library/reports).
  const byBase = [...navigationSections]
    .sort((a, b) => b.basePath.length - a.basePath.length)
    .find((s) => pathname === s.basePath || pathname.startsWith(`${s.basePath}/`));
  if (byBase) return byBase;

  if (pathname.startsWith("/inbox") || pathname.startsWith("/library")) {
    return navigationSections.find((s) => s.key === "workspace");
  }
  return undefined;
}
