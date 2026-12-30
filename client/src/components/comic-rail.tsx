import { useQuery, useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Panel } from "@shared/schema";
import { ArrowUp, ArrowDown, Copy, X, BookOpen, Download, Type, MessageCircle, Trash2 } from "lucide-react";
import type JSZip from "jszip";

interface Props {
  selectedImage: string | null;
  onSendBack: (imageUrl: string, target: "img2img" | "inpaint" | "draw") => void;
  onViewImage?: (index: number) => void;
  comicId: number | null;
}

export function ComicRail({ selectedImage, onSendBack, onViewImage, comicId }: Props) {
  const { data: panels = [], isLoading } = useQuery<Panel[]>({
    queryKey: ["/api/panels", comicId],
    queryFn: async () => {
      if (comicId === null) return [];
      const res = await apiRequest("GET", `/api/panels?comicId=${comicId}`, undefined);
      return res.json() as Promise<Panel[]>;
    },
    enabled: comicId !== null,
  });
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBaseName, setExportBaseName] = useState("comic");
  const [exporting, setExporting] = useState<"separate" | "stitched" | "both" | null>(null);
  const [letteringPanel, setLetteringPanel] = useState<Panel | null>(null);
  const [draftBubbles, setDraftBubbles] = useState<LetteringItem[]>([]);
  const [selectedBubbleId, setSelectedBubbleId] = useState<string | null>(null);

  const add = useMutation({
    mutationFn: async (imageUrl: string) => {
      if (comicId === null) throw new Error("No active comic");
      const r = await apiRequest("POST", "/api/panels", { imageUrl, caption: "", comicId });
      return r.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/panels", comicId] }),
  });

  const remove = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/panels/${id}`, undefined);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/panels", comicId] }),
  });

  const reorder = useMutation({
    mutationFn: async (ids: number[]) => {
      if (comicId === null) throw new Error("No active comic");
      const r = await apiRequest("POST", "/api/panels/reorder", { comicId, ids });
      return r.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/panels", comicId] }),
  });

  const move = (idx: number, dir: -1 | 1) => {
    const ids = panels.map((p) => p.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    reorder.mutate(ids);
  };

  const duplicate = (p: Panel) => {
    add.mutate(p.imageUrl, {
      onSuccess: async (created: Panel) => {
        if (p.letteringJson && p.letteringJson !== "[]") {
          await apiRequest("PATCH", `/api/panels/${created.id}`, { letteringJson: p.letteringJson, caption: p.caption || "" });
          queryClient.invalidateQueries({ queryKey: ["/api/panels"] });
        }
      },
    });
  };

  const updateLettering = useMutation({
    mutationFn: async ({ id, bubbles }: { id: number; bubbles: LetteringItem[] }) => {
      const r = await apiRequest("PATCH", `/api/panels/${id}`, { letteringJson: JSON.stringify(bubbles) });
      return r.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/panels", comicId] });
      setLetteringPanel(null);
    },
  });

  const openLettering = (panel: Panel) => {
    const bubbles = parseLettering(panel.letteringJson);
    setLetteringPanel(panel);
    setDraftBubbles(bubbles);
    setSelectedBubbleId(bubbles[0]?.id || null);
  };

  const addBubble = (kind: LetteringItem["kind"]) => {
    const next: LetteringItem = {
      id: `letter-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      kind,
      text: kind === "caption" ? "CAPTION TEXT" : "Speech bubble",
      x: kind === "caption" ? 0.5 : 0.55,
      y: kind === "caption" ? 0.12 : 0.22,
      width: kind === "caption" ? 0.72 : 0.5,
      fontSize: kind === "caption" ? 34 : 30,
      align: "center",
      fill: kind === "caption" ? "#111111" : "#ffffff",
      stroke: "#0f0f14",
      color: kind === "caption" ? "#ffffff" : "#0f0f14",
    };
    setDraftBubbles((items) => [...items, next]);
    setSelectedBubbleId(next.id);
  };

  const updateBubble = (id: string, patch: Partial<LetteringItem>) => {
    setDraftBubbles((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
  };

  const selectedBubble = draftBubbles.find((item) => item.id === selectedBubbleId) || null;

  const exportComic = async (mode: "separate" | "stitched" | "both") => {
    if (panels.length === 0 || exporting) return;
    const baseName = sanitizeFileBase(exportBaseName) || "comic";
    setExporting(mode);
    try {
      if (mode === "stitched") {
        const stitched = await stitchPanels(panels);
        downloadBlob(stitched, `${baseName}_stitched.png`);
      } else {
        const { default: JSZip } = await import("jszip");
        const zip = new JSZip();
        await addSeparatePanelsToZip(zip, panels, baseName);
        if (mode === "both") {
          const stitched = await stitchPanels(panels);
          zip.file(`${baseName}_stitched.png`, stitched);
        }
        const blob = await zip.generateAsync({ type: "blob" });
        downloadBlob(blob, `${baseName}_${mode}.zip`);
      }
      setExportOpen(false);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0" data-testid="comic-rail">
      <div className="shrink-0 px-3 py-2 border-b border-border bg-card/60 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-md bg-vermillion/15 border border-vermillion/40 flex items-center justify-center">
            <BookOpen className="h-3.5 w-3.5 text-vermillion" />
          </div>
          <div>
            <div className="text-sm font-medium leading-none">Comic</div>
            <div className="text-[10px] text-muted-foreground font-mono">vertical assembly</div>
          </div>
        </div>
        <Badge variant="outline" className="text-[10px] font-mono" data-testid="badge-panel-count">
          {panels.length} panels
        </Badge>
      </div>

      <div className="shrink-0 px-3 py-2 border-b border-border bg-background/40 flex flex-wrap gap-2">
        <Button
          size="sm"
          className="flex-1 bg-vermillion text-primary-foreground hover:bg-vermillion/90 h-8"
          disabled={!selectedImage || add.isPending}
          onClick={() => selectedImage && add.mutate(selectedImage)}
          data-testid="button-add-to-comic"
        >
          + Add to comic
        </Button>
        <Dialog open={exportOpen} onOpenChange={setExportOpen}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" className="h-8" disabled={panels.length === 0} data-testid="button-export-comic">
              <Download className="h-3.5 w-3.5 mr-1" /> Export
            </Button>
          </DialogTrigger>
          <DialogContent className="bg-card border-border [overflow-wrap:anywhere] [&_button]:whitespace-normal" data-testid="dialog-export-comic">
            <DialogHeader>
              <DialogTitle>Export comic</DialogTitle>
              <DialogDescription>
                Choose whether to export numbered panel files, one long stitched image, or both.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              <div className="rounded-md border border-border bg-background/50 p-3">
                <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">Base filename</div>
                <Input
                  value={exportBaseName}
                  onChange={(e) => setExportBaseName(e.target.value)}
                  placeholder="comic"
                  className="h-8 font-mono text-xs"
                  data-testid="input-export-base-name"
                />
                <div className="mt-2 text-[11px] text-muted-foreground">
                  Separate files will be named <span className="font-mono text-foreground">{sanitizeFileBase(exportBaseName) || "comic"}1.png</span>,{" "}
                  <span className="font-mono text-foreground">{sanitizeFileBase(exportBaseName) || "comic"}2.png</span>, etc.
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="justify-start h-auto py-3"
                  onClick={() => exportComic("separate")}
                  disabled={Boolean(exporting)}
                  data-testid="button-export-separate"
                >
                  <Download className="h-4 w-4 mr-2" />
                  <span className="text-left">
                    <span className="block">Export numbered images</span>
                    <span className="block text-[11px] text-muted-foreground">Creates a zip with {panels.length} files: comic1.png, comic2.png…</span>
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="justify-start h-auto py-3"
                  onClick={() => exportComic("stitched")}
                  disabled={Boolean(exporting)}
                  data-testid="button-export-stitched"
                >
                  <Download className="h-4 w-4 mr-2" />
                  <span className="text-left">
                    <span className="block">Export one stitched image</span>
                    <span className="block text-[11px] text-muted-foreground">Stacks panels top-to-bottom into one long PNG.</span>
                  </span>
                </Button>
                <Button
                  type="button"
                  className="justify-start h-auto py-3 bg-vermillion text-primary-foreground hover:bg-vermillion/90"
                  onClick={() => exportComic("both")}
                  disabled={Boolean(exporting)}
                  data-testid="button-export-both"
                >
                  <Download className="h-4 w-4 mr-2" />
                  <span className="text-left">
                    <span className="block">Export both</span>
                    <span className="block text-[11px] text-primary-foreground/80">Creates a zip with numbered images plus the stitched PNG.</span>
                  </span>
                </Button>
              </div>
              {exporting && <div className="text-xs text-muted-foreground font-mono">exporting {exporting}…</div>}
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        <div className="px-3 py-3 flex flex-col gap-3">
          {isLoading && (
            <div className="text-xs text-muted-foreground">loading panels…</div>
          )}
          {!isLoading && panels.length === 0 && (
            <div className="text-center py-10 px-2">
              <div className="mx-auto h-10 w-7 border-2 border-dashed border-border rounded-sm flex items-center justify-center text-muted-foreground/60 mb-3">
                <BookOpen className="h-4 w-4" />
              </div>
              <div className="text-xs uppercase tracking-widest text-muted-foreground">Empty comic</div>
              <div className="text-[11px] text-muted-foreground/80 mt-2 leading-relaxed">
                Generate or select a panel,<br/>then press <span className="text-vermillion font-medium">Add to comic</span>.
              </div>
            </div>
          )}
          {panels.map((p, i) => (
            <div key={p.id} className="comic-panel group relative rounded-md border border-border bg-card overflow-hidden" data-testid={`panel-${p.id}`}>
              <div className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-sm bg-[#0a0a0d]/85 border border-vermillion/60 text-[10px] font-mono text-vermillion">
                #{String(i + 1).padStart(2, "0")}
              </div>
              <button type="button" className="block w-full text-left relative" onClick={() => onViewImage?.(i)} data-testid={`button-view-panel-${p.id}`}>
                <img src={p.imageUrl} alt={`panel ${i + 1}`} className="w-full block" loading="lazy" decoding="async" />
                <PanelLetteringOverlay bubbles={parseLettering(p.letteringJson)} />
              </button>
              <div className="panel-tools bg-gradient-to-t from-[#0a0a0d]/95 via-[#0a0a0d]/40 to-transparent p-2 flex flex-wrap gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => move(i, -1)} disabled={i === 0} data-testid={`button-panel-up-${p.id}`}>
                  <ArrowUp className="h-3 w-3" />
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => move(i, 1)} disabled={i === panels.length - 1} data-testid={`button-panel-down-${p.id}`}>
                  <ArrowDown className="h-3 w-3" />
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => duplicate(p)} data-testid={`button-panel-dup-${p.id}`}>
                  <Copy className="h-3 w-3" />
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => onSendBack(p.imageUrl, "img2img")} data-testid={`button-panel-i2i-${p.id}`}>
                  i2i
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => onSendBack(p.imageUrl, "inpaint")} data-testid={`button-panel-inpaint-${p.id}`}>
                  inpaint
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => onSendBack(p.imageUrl, "draw")} data-testid={`button-panel-draw-${p.id}`}>
                  draw
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px]" onClick={() => openLettering(p)} data-testid={`button-panel-lettering-${p.id}`}>
                  <Type className="h-3 w-3 mr-0.5" /> text
                </Button>
                <Button size="sm" variant="outline" className="h-6 px-1.5 text-[10px] ml-auto text-destructive border-destructive/40" onClick={() => remove.mutate(p.id)} data-testid={`button-panel-remove-${p.id}`}>
                  <X className="h-3 w-3" />
                </Button>
              </div>
            </div>
          ))}
          {panels.length > 0 && (
            <div className="text-center text-[10px] text-muted-foreground/70 font-mono py-3 border-t border-dashed border-border">
              — end · {panels.length} panels —
            </div>
          )}
        </div>
      </div>
      <Dialog open={Boolean(letteringPanel)} onOpenChange={(open) => !open && setLetteringPanel(null)}>
        <DialogContent className="bg-card border-border max-w-5xl" data-testid="dialog-panel-lettering">
          <DialogHeader>
            <DialogTitle>Panel lettering</DialogTitle>
            <DialogDescription>
              Add caption boxes or speech bubbles, then drag them into place. Exported comic images include this lettering.
            </DialogDescription>
          </DialogHeader>
          {letteringPanel && (
            <LetteringEditor
              panel={letteringPanel}
              bubbles={draftBubbles}
              selectedId={selectedBubbleId}
              selectedBubble={selectedBubble}
              onSelect={setSelectedBubbleId}
              onAdd={addBubble}
              onChange={updateBubble}
              onRemove={(id) => {
                setDraftBubbles((items) => items.filter((item) => item.id !== id));
                if (selectedBubbleId === id) setSelectedBubbleId(null);
              }}
              onSave={() => updateLettering.mutate({ id: letteringPanel.id, bubbles: draftBubbles })}
              saving={updateLettering.isPending}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export type LetteringItem = {
  id: string;
  kind: "speech" | "caption" | "thought";
  text: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  align: "left" | "center";
  fill: string;
  stroke: string;
  color: string;
};

export function parseLettering(value: string | null | undefined): LetteringItem[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.text === "string")
      .map((item, index) => ({
        id: typeof item.id === "string" ? item.id : `letter-${index}`,
        kind: item.kind === "caption" || item.kind === "thought" ? item.kind : "speech",
        text: item.text,
        x: clamp01(typeof item.x === "number" ? item.x : 0.5),
        y: clamp01(typeof item.y === "number" ? item.y : 0.2),
        width: Math.max(0.18, Math.min(0.94, typeof item.width === "number" ? item.width : 0.5)),
        fontSize: Math.max(12, Math.min(96, typeof item.fontSize === "number" ? item.fontSize : 30)),
        align: item.align === "left" ? "left" : "center",
        fill: typeof item.fill === "string" ? item.fill : "#ffffff",
        stroke: typeof item.stroke === "string" ? item.stroke : "#0f0f14",
        color: typeof item.color === "string" ? item.color : "#0f0f14",
      }));
  } catch {
    return [];
  }
}

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function PanelLetteringOverlay({ bubbles, compact = true }: { bubbles: LetteringItem[]; compact?: boolean }) {
  if (bubbles.length === 0) return null;
  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {bubbles.map((bubble) => (
        <LetteringBubble key={bubble.id} bubble={bubble} compact={compact} />
      ))}
    </div>
  );
}

function LetteringBubble({
  bubble,
  compact,
  scale = compact ? 0.34 : 1,
  selected,
  onPointerDown,
}: {
  bubble: LetteringItem;
  compact?: boolean;
  scale?: number;
  selected?: boolean;
  onPointerDown?: (event: React.PointerEvent<HTMLDivElement>, bubble: LetteringItem) => void;
}) {
  return (
    <div
      role={onPointerDown ? "button" : undefined}
      tabIndex={onPointerDown ? 0 : undefined}
      onPointerDown={(event) => onPointerDown?.(event, bubble)}
      className={`absolute touch-none select-none whitespace-pre-wrap [overflow-wrap:anywhere] leading-tight font-bold ${bubble.kind === "caption" ? "rounded-sm uppercase tracking-wide" : "rounded-[999px]"} ${selected ? "ring-2 ring-vermillion ring-offset-2 ring-offset-card" : ""}`}
      style={{
        left: `${bubble.x * 100}%`,
        top: `${bubble.y * 100}%`,
        width: `${bubble.width * 100}%`,
        transform: "translate(-50%, -50%)",
        fontSize: `${Math.max(8, bubble.fontSize * scale)}px`,
        padding: bubble.kind === "caption" ? `${7 * scale}px ${10 * scale}px` : `${12 * scale}px ${16 * scale}px`,
        textAlign: bubble.align,
        color: bubble.color,
        background: bubble.fill,
        border: `${Math.max(1, 3 * scale)}px solid ${bubble.stroke}`,
        boxShadow: compact ? "0 2px 10px rgba(0,0,0,0.35)" : "0 10px 30px rgba(0,0,0,0.35)",
        cursor: onPointerDown ? "grab" : "default",
      }}
      data-testid={`lettering-bubble-${bubble.id}`}
    >
      {bubble.text || "Text"}
      {bubble.kind === "speech" && (
        <span
          className="absolute block rotate-45"
          style={{
            width: `${18 * scale}px`,
            height: `${18 * scale}px`,
            right: `${28 * scale}px`,
            bottom: `${-10 * scale}px`,
            background: bubble.fill,
            borderRight: `${Math.max(1, 3 * scale)}px solid ${bubble.stroke}`,
            borderBottom: `${Math.max(1, 3 * scale)}px solid ${bubble.stroke}`,
          }}
        />
      )}
      {bubble.kind === "thought" && (
        <>
          <span className="absolute rounded-full" style={{ width: `${13 * scale}px`, height: `${13 * scale}px`, right: `${34 * scale}px`, bottom: `${-14 * scale}px`, background: bubble.fill, border: `${Math.max(1, 3 * scale)}px solid ${bubble.stroke}` }} />
          <span className="absolute rounded-full" style={{ width: `${8 * scale}px`, height: `${8 * scale}px`, right: `${22 * scale}px`, bottom: `${-25 * scale}px`, background: bubble.fill, border: `${Math.max(1, 2 * scale)}px solid ${bubble.stroke}` }} />
        </>
      )}
    </div>
  );
}

export function LetteringEditor({
  panel,
  bubbles,
  selectedId,
  selectedBubble,
  onSelect,
  onAdd,
  onChange,
  onRemove,
  onSave,
  saving,
}: {
  panel: Panel;
  bubbles: LetteringItem[];
  selectedId: string | null;
  selectedBubble: LetteringItem | null;
  onSelect: (id: string | null) => void;
  onAdd: (kind: LetteringItem["kind"]) => void;
  onChange: (id: string, patch: Partial<LetteringItem>) => void;
  onRemove: (id: string) => void;
  onSave: () => void;
  saving: boolean;
}) {
  // Match the displayed image, including when the available height changes.
  const preview = useRef<HTMLImageElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const image = preview.current;
    if (!image) return;
    const update = () => {
      if (image.naturalWidth) setScale(image.clientWidth / image.naturalWidth);
    };
    const observer = new ResizeObserver(update);
    observer.observe(image);
    image.addEventListener("load", update);
    return () => {
      image.removeEventListener("load", update);
      observer.disconnect();
    };
  }, [panel.imageUrl]);

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>, bubble: LetteringItem) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect(bubble.id);
    const container = event.currentTarget.closest("[data-lettering-preview]") as HTMLElement | null;
    const rect = container?.getBoundingClientRect();
    if (!rect) return;
    const move = (clientX: number, clientY: number) => {
      onChange(bubble.id, {
        x: clamp01((clientX - rect.left) / rect.width),
        y: clamp01((clientY - rect.top) / rect.height),
      });
    };
    move(event.clientX, event.clientY);
    const onMove = (moveEvent: PointerEvent) => move(moveEvent.clientX, moveEvent.clientY);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("select-none");
    };
    document.body.classList.add("select-none");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_300px] items-start gap-4">
      <div className="min-w-0 rounded-md border border-border bg-background/50 p-3">
        <div className="relative mx-auto w-fit max-w-full overflow-hidden rounded-md border border-border bg-[#0f0f14]" data-lettering-preview data-testid="preview-lettering-panel">
          <img ref={preview} src={panel.imageUrl} alt="panel lettering preview" className="block max-h-[60dvh] md:max-h-[max(180px,calc(100dvh-244px))]" draggable={false} />
          <div className="absolute inset-0">
            {bubbles.map((bubble) => (
              <LetteringBubble
                key={bubble.id}
                bubble={bubble}
                compact={false}
                scale={scale}
                selected={bubble.id === selectedId}
                onPointerDown={beginDrag}
              />
            ))}
          </div>
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground">
          Drag a bubble by clicking it on the panel. Use the controls to tune size, width, and colors.
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere] md:max-h-[max(260px,calc(100dvh-170px))] md:overflow-y-auto md:scroll-pb-12 md:pr-2 [&>*]:shrink-0">
        <div className="grid grid-cols-3 gap-2 [&>button]:gap-1 [&>button]:px-1">
          <Button type="button" size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => onAdd("speech")} data-testid="button-add-speech-bubble">
            <MessageCircle className="h-3.5 w-3.5 mr-1" /> Speech
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => onAdd("thought")} data-testid="button-add-thought-bubble">
            <MessageCircle className="h-3.5 w-3.5 mr-1" /> Thought
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => onAdd("caption")} data-testid="button-add-caption-box">
            <Type className="h-3.5 w-3.5 mr-1" /> Caption
          </Button>
        </div>

        <div className="rounded-md border border-border bg-background/40 p-2 flex flex-col gap-1.5 max-h-32 overflow-auto">
          {bubbles.map((bubble, index) => (
            <button
              key={bubble.id}
              type="button"
              onClick={() => onSelect(bubble.id)}
              className={`rounded border px-2 py-1.5 text-left text-[11px] ${bubble.id === selectedId ? "border-vermillion bg-vermillion/10" : "border-border bg-card/40"}`}
              data-testid={`button-select-lettering-${bubble.id}`}
            >
              <span className="font-mono text-muted-foreground">#{index + 1}</span> {bubble.kind}: {bubble.text.slice(0, 34) || "Text"}
            </button>
          ))}
          {bubbles.length === 0 && <div className="text-[11px] text-muted-foreground italic">No text or bubbles yet.</div>}
        </div>

        {selectedBubble ? (
          <div className="rounded-md border border-border bg-background/40 p-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-[10px] uppercase tracking-widest text-muted-foreground">
              Text
              <Textarea
                value={selectedBubble.text}
                onChange={(event) => onChange(selectedBubble.id, { text: event.target.value })}
                className="min-h-24 resize-y text-xs normal-case tracking-normal"
                data-testid="textarea-lettering-text"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] uppercase tracking-widest text-muted-foreground">
              Bubble style
              <select
                value={selectedBubble.kind}
                onChange={(event) => onChange(selectedBubble.id, { kind: event.target.value as LetteringItem["kind"] })}
                className="h-8 rounded-md border border-border bg-background/60 px-2 text-xs normal-case tracking-normal text-foreground"
                data-testid="select-lettering-kind"
              >
                <option value="speech">speech bubble</option>
                <option value="thought">thought bubble</option>
                <option value="caption">caption box</option>
              </select>
            </label>
            <RangeControl label="Font size" value={selectedBubble.fontSize} min={12} max={72} step={1} onChange={(fontSize) => onChange(selectedBubble.id, { fontSize })} testId="range-lettering-font-size" />
            <RangeControl label="Bubble width" value={selectedBubble.width} min={0.18} max={0.94} step={0.01} onChange={(width) => onChange(selectedBubble.id, { width })} testId="range-lettering-width" />
            <div className="grid grid-cols-3 gap-2">
              <ColorControl label="Text" value={selectedBubble.color} onChange={(color) => onChange(selectedBubble.id, { color })} testId="color-lettering-text" />
              <ColorControl label="Fill" value={selectedBubble.fill} onChange={(fill) => onChange(selectedBubble.id, { fill })} testId="color-lettering-fill" />
              <ColorControl label="Border" value={selectedBubble.stroke} onChange={(stroke) => onChange(selectedBubble.id, { stroke })} testId="color-lettering-stroke" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" size="sm" variant={selectedBubble.align === "left" ? "default" : "outline"} className="h-8 text-[11px]" onClick={() => onChange(selectedBubble.id, { align: "left" })} data-testid="button-lettering-align-left">
                Left
              </Button>
              <Button type="button" size="sm" variant={selectedBubble.align === "center" ? "default" : "outline"} className="h-8 text-[11px]" onClick={() => onChange(selectedBubble.id, { align: "center" })} data-testid="button-lettering-align-center">
                Center
              </Button>
            </div>
            <Button type="button" size="sm" variant="outline" className="h-8 text-destructive border-destructive/40" onClick={() => onRemove(selectedBubble.id)} data-testid="button-remove-lettering">
              <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove selected
            </Button>
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            Add or select a lettering item to edit it.
          </div>
        )}

        <Button type="button" className="md:!sticky bottom-0 bg-vermillion text-primary-foreground hover:bg-vermillion/90" onClick={onSave} disabled={saving} data-testid="button-save-lettering">
          {saving ? "Saving…" : "Save lettering"}
        </Button>
      </div>
    </div>
  );
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  onChange,
  testId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  testId: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-[10px] uppercase tracking-widest text-muted-foreground">
      <span className="flex justify-between"><span>{label}</span><span className="font-mono">{value.toFixed(step < 1 ? 2 : 0)}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} data-testid={testId} />
    </label>
  );
}

function ColorControl({ label, value, onChange, testId }: { label: string; value: string; onChange: (value: string) => void; testId: string }) {
  return (
    <label className="flex flex-col gap-1 text-[10px] uppercase tracking-widest text-muted-foreground">
      {label}
      <Input type="color" value={value} onChange={(event) => onChange(event.target.value)} className="h-8 p-1" data-testid={testId} />
    </label>
  );
}

function sanitizeFileBase(name: string): string {
  return name.trim().replace(/[^a-z0-9_-]+/gi, "_").replace(/^_+|_+$/g, "");
}

async function addSeparatePanelsToZip(zip: JSZip, panels: Panel[], baseName: string) {
  for (let i = 0; i < panels.length; i++) {
    const panel = panels[i];
    const blob = await renderPanelToBlob(panel);
    zip.file(`${baseName}${i + 1}.png`, blob);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image for stitching."));
    img.src = url;
  });
}

async function renderPanelToBlob(panel: Panel): Promise<Blob> {
  const img = await loadImage(panel.imageUrl);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas export is not supported in this browser.");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const bubble of parseLettering(panel.letteringJson)) {
    drawLettering(ctx, bubble, canvas.width, canvas.height);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not create panel PNG."));
    }, "image/png");
  });
}

function drawLettering(ctx: CanvasRenderingContext2D, bubble: LetteringItem, canvasWidth: number, canvasHeight: number) {
  const x = bubble.x * canvasWidth;
  const y = bubble.y * canvasHeight;
  const boxWidth = Math.max(80, bubble.width * canvasWidth);
  const fontSize = Math.max(12, bubble.fontSize);
  const paddingX = bubble.kind === "caption" ? fontSize * 0.45 : fontSize * 0.7;
  const paddingY = bubble.kind === "caption" ? fontSize * 0.28 : fontSize * 0.5;
  ctx.font = `700 ${fontSize}px Arial, sans-serif`;
  const lines = wrapCanvasText(ctx, bubble.text || "Text", boxWidth - paddingX * 2);
  const lineHeight = fontSize * 1.14;
  const boxHeight = Math.max(fontSize + paddingY * 2, lines.length * lineHeight + paddingY * 2);
  const left = x - boxWidth / 2;
  const top = y - boxHeight / 2;
  ctx.save();
  ctx.lineWidth = Math.max(3, fontSize * 0.1);
  ctx.strokeStyle = bubble.stroke;
  ctx.fillStyle = bubble.fill;
  if (bubble.kind === "caption") {
    roundRect(ctx, left, top, boxWidth, boxHeight, Math.max(3, fontSize * 0.08));
    ctx.fill();
    ctx.stroke();
  } else {
    roundRect(ctx, left, top, boxWidth, boxHeight, boxHeight / 2);
    ctx.fill();
    ctx.stroke();
    if (bubble.kind === "speech") {
      ctx.beginPath();
      ctx.moveTo(left + boxWidth * 0.68, top + boxHeight - 2);
      ctx.lineTo(left + boxWidth * 0.78, top + boxHeight + fontSize * 0.62);
      ctx.lineTo(left + boxWidth * 0.57, top + boxHeight * 0.86);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(left + boxWidth * 0.72, top + boxHeight + fontSize * 0.35, fontSize * 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(left + boxWidth * 0.8, top + boxHeight + fontSize * 0.78, fontSize * 0.14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.fillStyle = bubble.color;
  ctx.textBaseline = "top";
  ctx.textAlign = bubble.align;
  const textX = bubble.align === "left" ? left + paddingX : left + boxWidth / 2;
  let textY = top + paddingY;
  for (const line of lines) {
    ctx.fillText(line, textX, textY);
    textY += lineHeight;
  }
  ctx.restore();
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const rawLines = text.split(/\n/g);
  const lines: string[] = [];
  for (const rawLine of rawLines) {
    const words = rawLine.split(/\s+/g).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    lines.push(line);
  }
  return lines;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

async function stitchPanels(panels: Panel[]): Promise<Blob> {
  const renderedPanelUrls = await Promise.all(panels.map(async (panel) => URL.createObjectURL(await renderPanelToBlob(panel))));
  const images = await Promise.all(renderedPanelUrls.map((url) => loadImage(url)));
  const targetWidth = Math.max(...images.map((img) => img.naturalWidth || img.width));
  const scaled = images.map((img) => {
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const scale = targetWidth / width;
    return { img, width: targetWidth, height: Math.round(height * scale) };
  });
  const totalHeight = scaled.reduce((sum, item) => sum + item.height, 0);
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = totalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas export is not supported in this browser.");
  ctx.fillStyle = "#0f0f14";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let y = 0;
  for (const item of scaled) {
    ctx.drawImage(item.img, 0, y, item.width, item.height);
    y += item.height;
  }
  renderedPanelUrls.forEach((url) => URL.revokeObjectURL(url));
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not create stitched PNG."));
    }, "image/png");
  });
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
