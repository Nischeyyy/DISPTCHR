"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SidebarLink {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  to?: string;
  urgent?: boolean;
}

export function CollapsibleSidebar({
  brand,
  sections,
  footer,
  defaultCollapsed = false,
  active,
  onSelect,
  className,
  linkComponent,
  closeDrawer,
  stageRef,
}: {
  brand: React.ReactNode;
  sections: { title?: string; links: SidebarLink[] }[];
  footer?: React.ReactNode;
  defaultCollapsed?: boolean;
  active?: string;
  onSelect?: (label: string) => void;
  className?: string;
  linkComponent?: React.ElementType;
  closeDrawer?: () => void;
  stageRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const rail = useRef<HTMLDivElement>(null);
  const previousWidth = useRef(0);

  function toggle() {
    const stage = stageRef?.current;
    // Sample the visible position, including a partially completed reversal.
    previousWidth.current = stage?.getBoundingClientRect().width ?? 0;
    setCollapsed(value => !value);
  }

  useLayoutEffect(() => {
    const stage = stageRef?.current;
    const panel = rail.current;
    const from = previousWidth.current;
    previousWidth.current = 0;
    if (!stage || !panel || !from || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Resize the workspace once. During the slide, only composite transforms.
    const to = stage.getBoundingClientRect().width;
    const delta = to - from;
    if (!to || Math.abs(delta) < 1) return;
    // Drive both edges from one frame callback. Independent animations can
    // finish a frame apart in Safari, leaving a visible seam on reversal.
    const pinned = panel.querySelectorAll<HTMLElement>("[data-pinned]");
    const start = performance.now();
    let frame: number;
    stage.style.transformOrigin = "right center";
    const reset = () => {
      stage.style.transformOrigin = "";
      stage.style.transform = "";
      panel.style.translate = "";
      pinned.forEach(element => { element.style.translate = ""; });
    };
    const draw = (now: number) => {
      const elapsed = Math.max(0, now - start);
      if (elapsed >= 200) return reset();
      const offset = delta * (1 - elapsed / 200) ** 3;
      stage.style.transform = `scale3d(${1 - offset / to}, 1, 1)`;
      panel.style.translate = `${offset}px 0`;
      pinned.forEach(element => { element.style.translate = `${-offset}px 0`; });
      frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
      reset();
    };
  }, [collapsed, stageRef]);

  return (
    <aside
      aria-label="Workspace"
      data-collapsed={collapsed}
      className={cn("portal-sidebar flex h-full shrink-0 flex-col text-foreground", collapsed ? "w-[68px]" : "w-64", className)}
    >
      <div ref={rail} className="portal-rail flex h-full w-64 flex-col bg-card">
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 pl-3 pr-4">
          <div data-pinned><div className="portal-nav-label">{brand}</div></div>
          <button
            type="button"
            onClick={closeDrawer ?? toggle}
            aria-label={closeDrawer ? "Close sidebar" : collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={closeDrawer ? undefined : !collapsed}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {closeDrawer ? <X className="size-5" /> : collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          </button>
        </div>
        <nav data-pinned aria-label="Workspace navigation" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-2">
          {sections.map((s, i) => (
            <div key={i}>
              {s.title && (
                <p className="portal-nav-label mb-1.5 px-2.5 text-xs font-medium text-muted-foreground truncate">
                  {s.title}
                </p>
              )}
              <ul className="space-y-0.5">
                {s.links.map((l) => {
                  const on = l.label === active;
                  const Item = l.to && linkComponent ? linkComponent : "button";
                  return (
                    <li key={l.label}>
                      <Item
                        {...(Item === "button" ? { type: "button" } : { to: l.to })}
                        title={collapsed ? l.label : undefined}
                        aria-current={on ? "page" : undefined}
                        onClick={() => { onSelect?.(l.label); closeDrawer?.(); }}
                        className={cn(
                          "group relative flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors",
                          on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                          l.urgent && !on && "bg-red-50 text-red-700 hover:bg-red-100",
                        )}
                      >
                        <l.icon className="size-[18px] shrink-0" />
                        <span className="portal-nav-label">{l.label}</span>
                        {l.badge && (
                          <span
                            className={cn(
                              "ml-auto rounded-full px-1.5 text-[10px] leading-4 font-semibold",
                              on ? "bg-background/20" : "bg-muted text-foreground",
                              l.urgent && "bg-red-600 text-white",
                              collapsed && "absolute top-1 right-1 ml-0 size-2 p-0 text-transparent",
                            )}
                          >
                            {l.badge}
                          </span>
                        )}
                      </Item>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        {footer && <div className="portal-nav-footer border-t p-3"><div data-pinned>{footer}</div></div>}
      </div>
    </aside>
  );
}

export function MobileSidebar(props: React.ComponentProps<typeof CollapsibleSidebar>) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="portal-menu-trigger" aria-label="Open sidebar"
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <Menu size={21} />
      </button>
      <dialog ref={dialog} className="portal-drawer" aria-label="Navigation"
        onClick={(event) => { if (event.target === dialog.current) dialog.current?.close(); }}>
        <CollapsibleSidebar {...props} defaultCollapsed={false} closeDrawer={() => dialog.current?.close()} />
      </dialog>
    </>
  );
}

export default CollapsibleSidebar;
