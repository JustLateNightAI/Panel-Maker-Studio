import { useEffect, useMemo, useRef, useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ChevronRight, Copy, ArrowUp, ArrowDown, Trash2, Plus, Check, GripVertical, Save, FolderOpen } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { PromptStack } from "@shared/schema";

export type PromptBlockTone = "positive" | "negative";

export type PromptBlock = {
  id: string;
  label: string;
  hint: string;
  glyph: string;
  tone: PromptBlockTone;
  enabled: boolean;
  value: string;
};

export type PromptSections = PromptBlock[];

const PRESET_BLOCKS: PromptBlock[] = [
  {
    id: "style",
    label: "Style",
    hint: "Art direction, medium, era",
    glyph: "✦",
    tone: "positive",
    enabled: true,
    value: "seinen manga ink, halftone shading, hard contrast",
  },
  {
    id: "camera",
    label: "Camera / Composition",
    hint: "Angle, lens, framing",
    glyph: "◐",
    tone: "positive",
    enabled: true,
    value: "low-angle hero shot, 35mm feel, rule of thirds",
  },
  {
    id: "lighting",
    label: "Lighting",
    hint: "Key, fill, mood",
    glyph: "☀",
    tone: "positive",
    enabled: true,
    value: "hard rim light, deep core shadow, neon fill",
  },
  {
    id: "background",
    label: "Background",
    hint: "Setting, environment",
    glyph: "▣",
    tone: "positive",
    enabled: true,
    value: "rain-slick Tokyo alley at midnight, hanging lanterns, steam vents",
  },
  {
    id: "character_body",
    label: "Character body",
    hint: "Build, face, hair",
    glyph: "☻",
    tone: "positive",
    enabled: true,
    value: "young woman, athletic build, sharp jawline, long black hair tied back",
  },
  {
    id: "clothing",
    label: "Clothing",
    hint: "Outfit, accessories",
    glyph: "✂",
    tone: "positive",
    enabled: true,
    value: "black tactical school uniform, red armband, fingerless gloves",
  },
  {
    id: "action",
    label: "Action / Pose",
    hint: "What's happening",
    glyph: "➤",
    tone: "positive",
    enabled: true,
    value: "mid-leap, sword drawn in iaido stance, hair whipping back",
  },
  {
    id: "negatives",
    label: "Negatives",
    hint: "What to avoid",
    glyph: "⊘",
    tone: "negative",
    enabled: true,
    value:
      "blurry, lowres, watermark, text, signature, extra fingers, deformed hands, jpeg artifacts, oversaturated, bad anatomy",
  },
];

export const DEFAULT_SECTIONS: PromptSections = PRESET_BLOCKS.map((b) => ({ ...b }));

export function composeFinalPrompt(blocks: PromptSections): { positive: string; negative: string } {
  const enabled = blocks.filter((b) => b.enabled && b.value.trim().length > 0);
  return {
    positive: enabled.filter((b) => b.tone === "positive").map((b) => b.value.trim()).join(", "),
    negative: enabled.filter((b) => b.tone === "negative").map((b) => b.value.trim()).join(", "),
  };
}

function slugifyLabel(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug || "custom";
}

function normalizeLoadedBlocks(value: unknown): PromptSections {
  if (!Array.isArray(value)) throw new Error("Saved prompt stack is not a valid block list.");
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const block = (raw && typeof raw === "object" ? raw : {}) as Partial<PromptBlock>;
    const label = typeof block.label === "string" && block.label.trim() ? block.label.trim() : `Prompt part ${index + 1}`;
    const baseId = typeof block.id === "string" && block.id.trim() ? slugifyLabel(block.id) : slugifyLabel(label);
    let id = baseId;
    let suffix = 2;
    while (seen.has(id)) id = `${baseId}_${suffix++}`;
    seen.add(id);
    return {
      id,
      label,
      hint: typeof block.hint === "string" ? block.hint : "Saved prompt part",
      glyph: typeof block.glyph === "string" && block.glyph.trim() ? block.glyph.slice(0, 2) : "＋",
      tone: block.tone === "negative" ? "negative" : "positive",
      enabled: typeof block.enabled === "boolean" ? block.enabled : true,
      value: typeof block.value === "string" ? block.value : "",
    };
  });
}

interface Props {
  sections: PromptSections;
  onChange: (next: PromptSections) => void;
}

export function PromptBuilder({ sections, onChange }: Props) {
  const { positive, negative } = useMemo(() => composeFinalPrompt(sections), [sections]);
  const { toast } = useToast();
  const [newLabel, setNewLabel] = useState("");
  const [stackName, setStackName] = useState("");
  const [selectedStackId, setSelectedStackId] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const sectionsRef = useRef(sections);
  const pointerDragIdRef = useRef<string | null>(null);

  const { data: promptStacks = [] } = useQuery<PromptStack[]>({
    queryKey: ["/api/prompt-stacks"],
  });

  const selectedStack = promptStacks.find((stack) => String(stack.id) === selectedStackId);

  useEffect(() => {
    if (selectedStack) setStackName(selectedStack.name);
  }, [selectedStack]);

  const savePromptStack = useMutation({
    mutationFn: async () => {
      const name = stackName.trim();
      if (!name) throw new Error("Name the prompt stack before saving.");
      const res = await apiRequest("POST", "/api/prompt-stacks", {
        name,
        sectionsJson: JSON.stringify(sections),
      });
      return res.json() as Promise<PromptStack>;
    },
    onSuccess: (saved) => {
      setSelectedStackId(String(saved.id));
      queryClient.invalidateQueries({ queryKey: ["/api/prompt-stacks"] });
      toast({ title: "Prompt stack saved", description: `${saved.name} is ready to load later.` });
    },
    onError: (err) => {
      toast({
        title: "Could not save prompt stack",
        description: err instanceof Error ? err.message : "Check the stack name and try again.",
        variant: "destructive",
      });
    },
  });

  useEffect(() => {
    sectionsRef.current = sections;
  }, [sections]);

  const enabledCount = sections.filter((b) => b.enabled && b.value.trim().length > 0).length;

  const updateBlock = (id: string, patch: Partial<PromptBlock>) => {
    onChange(sections.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const moveBlock = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= sections.length) return;
    const next = [...sections];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const moveBlockToIndex = (dragId: string, targetId: string) => {
    if (dragId === targetId) return;
    const from = sections.findIndex((b) => b.id === dragId);
    const to = sections.findIndex((b) => b.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...sections];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onChange(next);
  };

  const moveBlockToIndexFromRef = (dragId: string, targetId: string) => {
    if (dragId === targetId) return;
    const current = sectionsRef.current;
    const from = current.findIndex((b) => b.id === dragId);
    const to = current.findIndex((b) => b.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    sectionsRef.current = next;
    onChange(next);
  };

  const beginPointerDrag = (id: string, event: React.PointerEvent) => {
    event.preventDefault();
    pointerDragIdRef.current = id;
    setDraggingId(id);
    const onMove = (moveEvent: PointerEvent) => {
      const target = document
        .elementFromPoint(moveEvent.clientX, moveEvent.clientY)
        ?.closest("[data-prompt-block-id]") as HTMLElement | null;
      const targetId = target?.dataset.promptBlockId;
      if (targetId && pointerDragIdRef.current && targetId !== pointerDragIdRef.current) {
        setDragOverId(targetId);
        moveBlockToIndexFromRef(pointerDragIdRef.current, targetId);
      }
    };
    const onUp = () => {
      pointerDragIdRef.current = null;
      setDraggingId(null);
      setDragOverId(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const deleteBlock = (id: string) => {
    onChange(sections.filter((b) => b.id !== id));
  };

  const addBlock = () => {
    const label = newLabel.trim() || "Custom detail";
    const baseId = slugifyLabel(label);
    let id = baseId;
    let suffix = 2;
    while (sections.some((b) => b.id === id)) {
      id = `${baseId}_${suffix++}`;
    }
    onChange([
      ...sections,
      {
        id,
        label,
        hint: "Describe this prompt part",
        glyph: "＋",
        tone: "positive",
        enabled: true,
        value: "",
      },
    ]);
    setNewLabel("");
  };

  const loadSelectedStack = () => {
    if (!selectedStack) {
      toast({ title: "Pick a saved stack first", description: "Choose a character or prompt stack to load." });
      return;
    }
    try {
      const next = normalizeLoadedBlocks(JSON.parse(selectedStack.sectionsJson));
      onChange(next);
      toast({ title: "Prompt stack loaded", description: `${selectedStack.name} replaced the current stack.` });
    } catch (err) {
      toast({
        title: "Could not load prompt stack",
        description: err instanceof Error ? err.message : "Saved stack data was invalid.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="prompt-builder">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Modular prompt</div>
          <div className="text-sm text-foreground/90">
            Add, delete, enable, disable, and reorder blocks. The final prompt follows this order.
          </div>
        </div>
        <Badge variant="outline" className="font-mono text-[10px]" data-testid="badge-filled-count">
          {enabledCount}/{sections.length} active
        </Badge>
      </div>

      <div className="flex gap-2">
        <Input
          value={stackName}
          onChange={(e) => setStackName(e.target.value)}
          placeholder="Stack name"
          className="h-8 text-xs"
          data-testid="input-prompt-stack-name"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              savePromptStack.mutate();
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 whitespace-nowrap"
          onClick={() => savePromptStack.mutate()}
          disabled={savePromptStack.isPending}
          data-testid="button-save-prompt-stack"
        >
          <Save className="h-3.5 w-3.5 mr-1" /> Save stack
        </Button>
      </div>

      <div className="flex gap-2">
        <select
          value={selectedStackId}
          onChange={(e) => setSelectedStackId(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background/60 px-2 text-xs text-foreground"
          data-testid="select-prompt-stack"
        >
          <option value="">Saved stacks…</option>
          {promptStacks.map((stack) => (
            <option key={stack.id} value={String(stack.id)}>
              {stack.name}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 whitespace-nowrap"
          onClick={loadSelectedStack}
          disabled={!selectedStack}
          data-testid="button-load-prompt-stack"
        >
          <FolderOpen className="h-3.5 w-3.5 mr-1" /> Load
        </Button>
      </div>

      <div className="flex gap-2">
        <Input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder="New block name"
          className="h-8 text-xs"
          data-testid="input-new-prompt-block"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addBlock();
            }
          }}
        />
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={addBlock} data-testid="button-add-prompt-block">
          <Plus className="h-3.5 w-3.5 mr-1" /> Add
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        {sections.map((block, index) => {
          const isNeg = block.tone === "negative";
          return (
            <div
              key={block.id}
              className={`relative rounded-md border bg-card/60 p-2 transition-colors ${
                isNeg ? "border-destructive/30" : "border-border"
              } ${!block.enabled ? "opacity-55" : ""} ${
                dragOverId === block.id && draggingId !== block.id ? "border-vermillion bg-vermillion/10" : ""
              } ${draggingId === block.id ? "opacity-45" : ""}`}
              data-testid={`section-${block.id}`}
              data-prompt-block-id={block.id}
              onDragOver={(e) => {
                if (!draggingId || draggingId === block.id) return;
                e.preventDefault();
                setDragOverId(block.id);
              }}
              onDragEnter={(e) => {
                if (!draggingId || draggingId === block.id) return;
                e.preventDefault();
                setDragOverId(block.id);
                moveBlockToIndex(draggingId, block.id);
              }}
              onDragLeave={() => {
                if (dragOverId === block.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const dragId = e.dataTransfer.getData("text/prompt-block") || draggingId;
                if (dragId) moveBlockToIndex(dragId, block.id);
                setDraggingId(null);
                setDragOverId(null);
              }}
            >
              <div
                className="mb-1.5 -mt-0.5 -mx-0.5 rounded-sm border border-transparent hover:border-vermillion/40 hover:bg-vermillion/10 cursor-grab active:cursor-grabbing flex items-center justify-center gap-1 py-0.5 text-[9px] uppercase tracking-widest text-muted-foreground select-none"
                onPointerDown={(e) => beginPointerDrag(block.id, e)}
                data-testid={`drag-strip-${block.id}`}
                title="Drag this top strip to reorder"
              >
                <GripVertical className="h-3.5 w-3.5" />
                drag to reorder
              </div>
              <div
                className="flex items-start justify-between mb-1.5 gap-1.5 rounded-md -m-0.5 p-0.5 hover:bg-background/35"
                draggable
                onDragStart={(e) => {
                  setDraggingId(block.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/prompt-block", block.id);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                data-testid={`drag-handle-${block.id}`}
                title="Drag this header to reorder the prompt part"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="inline-flex h-6 w-4 items-center justify-center text-muted-foreground flex-shrink-0">
                    <GripVertical className="h-4 w-4" />
                  </span>
                  <button
                    type="button"
                    onClick={() => updateBlock(block.id, { enabled: !block.enabled })}
                    className={`inline-flex h-5 w-5 items-center justify-center rounded-sm border flex-shrink-0 ${
                      block.enabled ? "bg-vermillion/20 border-vermillion/50 text-vermillion" : "bg-background/70 border-border text-muted-foreground"
                    }`}
                    data-testid={`button-toggle-block-${block.id}`}
                    title={block.enabled ? "Disable this prompt part" : "Enable this prompt part"}
                  >
                    {block.enabled && <Check className="h-3.5 w-3.5" />}
                  </button>
                  <span
                    className={`inline-flex h-5 w-5 items-center justify-center rounded-sm text-[10px] font-mono flex-shrink-0 ${
                      isNeg ? "bg-destructive/15 text-destructive" : "bg-vermillion/15 text-vermillion"
                    }`}
                  >
                    {block.glyph}
                  </span>
                  <select
                    value={block.tone}
                    onChange={(e) => updateBlock(block.id, { tone: e.target.value as PromptBlockTone })}
                    className="h-6 min-w-0 rounded-md border border-border bg-background/60 px-1 text-[10px] text-foreground"
                    data-testid={`select-tone-${block.id}`}
                  >
                    <option value="positive">positive</option>
                    <option value="negative">negative</option>
                  </select>
                </div>
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => moveBlock(index, -1)} disabled={index === 0} data-testid={`button-move-up-${block.id}`} title="Move up">
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => moveBlock(index, 1)} disabled={index === sections.length - 1} data-testid={`button-move-down-${block.id}`} title="Move down">
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-destructive" onClick={() => deleteBlock(block.id)} data-testid={`button-delete-${block.id}`} title="Delete block">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <Input
                value={block.label}
                onChange={(e) => updateBlock(block.id, { label: e.target.value })}
                className="h-6 px-2 text-[11px] md:text-[11px] uppercase tracking-wider bg-background/50"
                data-testid={`input-label-${block.id}`}
              />
              <div className="my-1 text-[10px] text-muted-foreground [overflow-wrap:anywhere]">{block.hint}</div>
              <Textarea
                value={block.value}
                onChange={(e) => updateBlock(block.id, { value: e.target.value })}
                placeholder={block.hint}
                rows={2}
                className="bg-background/60 border-border/60 text-xs resize-y min-h-[42px] max-h-[320px] font-mono"
                data-testid={`textarea-${block.id}`}
              />
            </div>
          );
        })}
      </div>

      <div className="rounded-md border border-vermillion/30 bg-card/80 overflow-hidden">
        <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-background/40">
          <div className="flex items-center gap-2 min-w-0">
            <ChevronRight className="h-3.5 w-3.5 text-vermillion flex-shrink-0" />
            <span className="text-xs uppercase tracking-[0.2em] text-foreground/80">Composed prompt</span>
            <span className="text-[10px] text-muted-foreground font-mono truncate">
              enabled positive blocks in listed order; enabled negative blocks below
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[11px]"
            onClick={() => {
              navigator.clipboard?.writeText(`POSITIVE:\n${positive}\n\nNEGATIVE:\n${negative}`);
              toast({ title: "Composed prompt copied" });
            }}
            data-testid="button-copy-composed"
          >
            <Copy className="h-3 w-3 mr-1" />
            Copy
          </Button>
        </div>
        <div className="flex flex-col divide-y divide-border">
          <div className="p-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">Positive</div>
            <div className="font-mono text-sm leading-relaxed text-foreground/90 whitespace-pre-wrap break-normal overflow-x-auto min-h-[3rem] [overflow-wrap:normal]" data-testid="text-composed-positive">
              {positive || <span className="text-muted-foreground italic">(empty — enable or fill positive blocks above)</span>}
            </div>
          </div>
          <div className="p-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">Negative</div>
            <div className="font-mono text-sm leading-relaxed text-foreground/80 whitespace-pre-wrap break-normal overflow-x-auto min-h-[3rem] [overflow-wrap:normal]" data-testid="text-composed-negative">
              {negative || <span className="text-muted-foreground italic">(empty)</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
