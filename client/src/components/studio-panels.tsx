import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeft, PanelRight, X } from "lucide-react";

type Side = "left" | "right";
type Widths = Partial<Record<Side, number>>;
const minimum = { left: 304, right: 264 };
// Match the point where the preview and prompt editor fit side by side.
const editorWidth = 680;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));

export function panelLayout(width: number, preferred: Widths, collapsed: Record<Side, boolean>) {
  const leftDock = width >= editorWidth + minimum.left;
  const rightDock = width >= editorWidth + minimum.left + minimum.right;
  const showLeft = leftDock && !collapsed.left;
  const showRight = rightDock && !collapsed.right;
  const available = width - editorWidth;
  const left = clamp(preferred.left ?? Math.min(390, width * 0.24), minimum.left,
    Math.min(560, available - (showRight ? minimum.right : 0)));
  const right = clamp(preferred.right ?? Math.min(320, width * 0.2), minimum.right,
    Math.min(560, available - (showLeft ? left : 0)));
  return {
    left: { docked: leftDock, width: left, max: Math.min(560, available - (showRight ? right : 0)) },
    right: { docked: rightDock, width: right, max: Math.min(560, available - (showLeft ? left : 0)) },
  };
}

export function useStudioPanels() {
  const [width, setWidth] = useState(() => window.innerWidth);
  const [preferred, setPreferred] = useState<Widths>({});
  const [collapsed, setCollapsed] = useState({ left: false, right: false });
  const [drawer, setDrawer] = useState<Side | null>(null);
  const workspace = useRef<HTMLElement>(null);
  const layout = panelLayout(width, preferred, collapsed);
  const activeDrawer = drawer && !layout[drawer].docked ? drawer : null;

  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useLayoutEffect(() => {
    if (drawer && !activeDrawer) setDrawer(null);
    if (workspace.current) workspace.current.inert = Boolean(activeDrawer);
    if (!activeDrawer) return;
    document.getElementById(`sidebar-${activeDrawer}`)?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="listbox"]')) return;
      setDrawer(null);
      document.getElementById(`toggle-${activeDrawer}`)?.focus();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [activeDrawer, drawer]);

  function panel(side: Side) {
    const { docked, width, max } = layout[side];
    return {
      side, docked, max, width,
      open: docked ? !collapsed[side] : activeDrawer === side,
      covered: !!activeDrawer && activeDrawer !== side,
      toggle: () => {
        setDrawer(docked || activeDrawer === side ? null : side);
        if (docked) setCollapsed(prev => ({ ...prev, [side]: !prev[side] }));
      },
      resize: (next?: number) => setPreferred(prev => ({
        ...prev, [side]: next === undefined ? undefined : clamp(next, minimum[side], max),
      })),
    };
  }
  return { left: panel("left"), right: panel("right"), workspace, activeDrawer, dismiss: () => setDrawer(null) };
}

type Panel = ReturnType<typeof useStudioPanels>["left"];

export function PanelToggle({ panel }: { panel: Panel }) {
  const { side, open, docked } = panel;
  const label = side === "left" ? "Controls" : "Comic";
  const Icon = open && !docked ? X : side === "left" ? PanelLeft : PanelRight;
  return (
    <button
      type="button"
      id={`toggle-${side}`}
      data-testid={`toggle-sidebar-${side}`}
      aria-controls={`sidebar-${side}`}
      aria-expanded={open}
      aria-label={label}
      title={`${open ? "Hide" : "Show"} ${label.toLowerCase()}`}
      onClick={panel.toggle}
      className={`flex shrink-0 items-center gap-2 px-3 text-xs font-medium hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-primary ${side === "left" ? "border-r" : "border-l flex-row-reverse"} ${open ? "bg-sidebar text-foreground" : "text-muted-foreground"}`}
    >
      <Icon className={`h-4 w-4 ${open ? "text-primary" : ""}`} />
      <span className="hidden min-[480px]:inline">{label}</span>
    </button>
  );
}

export function StudioPanel({ panel, children }: { panel: Panel; children: ReactNode }) {
  const { side, open, docked, width, max, resize } = panel;
  const start = useRef(0);
  const direction = side === "left" ? 1 : -1;
  const divider = open && docked && max > minimum[side] && !panel.covered && (
    <div
      role="separator"
      aria-label={side === "left" ? "Resize controls" : "Resize comic rail"}
      aria-orientation="vertical"
      aria-valuemin={minimum[side]} aria-valuemax={max} aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      className="group z-20 -mx-1 flex w-2 shrink-0 cursor-col-resize touch-none select-none items-center justify-center hover:bg-primary/10 focus-visible:bg-primary/20"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = width - direction * event.clientX;
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(start.current + direction * event.clientX);
      }}
      onDoubleClick={() => resize()}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resize(width + direction * (event.key === "ArrowRight" ? 16 : -16));
      }}
      data-testid={`handle-resize-${side}-sidebar`}
    >
      <div className="h-12 w-1 rounded-full bg-border transition-colors group-hover:bg-primary/70" />
    </div>
  );
  return (
    <>
      {side === "right" && divider}
      <aside
        id={`sidebar-${side}`}
        data-testid={`sidebar-${side}`}
        aria-label={side === "left" ? "Studio controls" : "Comic assembly"}
        ref={node => { if (node) node.inert = panel.covered; }}
        tabIndex={-1}
        className={`${open ? "flex" : "hidden"} min-h-0 min-w-0 shrink-0 flex-col outline-none ${side === "left" ? "left-0 border-r" : "right-0 border-l"} ${docked ? "bg-sidebar/60" : "absolute inset-y-0 z-40 w-[min(360px,100%)] bg-sidebar shadow-2xl"}`}
        style={docked ? { width } : undefined}
      >
        {children}
      </aside>
      {side === "left" && divider}
    </>
  );
}
