import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  Plus,
  Trash2,
  Eye,
  EyeOff,
  GripVertical,
  Lock,
  Unlock,
  Copy,
  Merge,
  ImageDown,
} from "lucide-react";
import type { DrawLayer } from "./types";

type Props = {
  layers: DrawLayer[];
  activeLayerId: number | null;
  zoom: number;
  canvasW: number;
  canvasH: number;
  onSelect: (id: number) => void;
  onAdd: () => void;
  onDelete: (id: number) => void;
  onToggleVisible: (id: number) => void;
  onToggleLock: (id: number) => void;
  onOpacity: (id: number, opacity: number) => void;
  onRename: (id: number, name: string) => void;
  onDuplicate: (id: number) => void;
  onMergeDown: (id: number) => void;
  onReorder: (dragId: number, targetId: number) => void;
  onRasterizeBase?: () => void;
  hasBase: boolean;
};

/** Display order: top of list = top of stack (reverse of paint order). */
export function LayersPanel({
  layers,
  activeLayerId,
  zoom,
  canvasW,
  canvasH,
  onSelect,
  onAdd,
  onDelete,
  onToggleVisible,
  onToggleLock,
  onOpacity,
  onRename,
  onDuplicate,
  onMergeDown,
  onReorder,
  onRasterizeBase,
  hasBase,
}: Props) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [dragId, setDragId] = useState<number | null>(null);

  // UI top-first
  const display = [...layers].reverse();

  const startRename = (layer: DrawLayer) => {
    setEditingId(layer.id);
    setEditName(layer.name);
  };

  const commitRename = () => {
    if (editingId != null && editName.trim()) onRename(editingId, editName.trim());
    setEditingId(null);
  };

  return (
    <div className="rounded-md border border-border bg-card/40 p-2 flex flex-col gap-2 min-h-0" data-testid="draw-layers-panel">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">Layers</div>
        <div className="font-mono text-[10px] text-muted-foreground">
          {canvasW}×{canvasH} · {Math.round(zoom * 100)}%
        </div>
        <Button type="button" size="sm" variant="outline" className="ml-auto h-7 px-2" onClick={onAdd} data-testid="button-add-layer">
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="text-[10px] leading-snug text-muted-foreground">
        Top of list is drawn on top. Drag to reorder. Double-click name to rename.
      </div>
      {hasBase && onRasterizeBase && (
        <Button type="button" size="sm" variant="outline" className="h-7 text-[10px]" onClick={onRasterizeBase} data-testid="button-rasterize-base">
          <ImageDown className="h-3.5 w-3.5 mr-1" /> Rasterize base into layer
        </Button>
      )}
      <div className="flex flex-col gap-2 overflow-auto min-h-0 flex-1">
        {display.map((layer) => {
          const paintIndex = layers.findIndex((l) => l.id === layer.id);
          return (
            <div
              key={layer.id}
              draggable
              onDragStart={(e) => {
                setDragId(layer.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/layer-id", String(layer.id));
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const id = Number(e.dataTransfer.getData("text/layer-id") || dragId);
                if (id) onReorder(id, layer.id);
                setDragId(null);
              }}
              onDragEnd={() => setDragId(null)}
              className={`rounded-md border p-2 flex flex-col gap-2 cursor-grab active:cursor-grabbing ${
                layer.id === activeLayerId ? "border-vermillion bg-vermillion/10" : "border-border bg-background/40"
              }`}
              data-testid={`row-layer-${layer.id}`}
            >
              <div className="flex items-center gap-1">
                <GripVertical className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                {editingId === layer.id ? (
                  <input
                    autoFocus
                    className="flex-1 min-w-0 h-6 text-xs bg-background border border-border rounded px-1"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") setEditingId(null);
                    }}
                    data-testid={`input-rename-layer-${layer.id}`}
                  />
                ) : (
                  <button
                    type="button"
                    className="text-left text-xs flex-1 truncate"
                    onClick={() => onSelect(layer.id)}
                    onDoubleClick={() => startRename(layer)}
                    data-testid={`button-select-layer-${layer.id}`}
                  >
                    {layer.name}
                  </button>
                )}
                <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onToggleLock(layer.id)} title={layer.locked ? "Unlock" : "Lock"} data-testid={`button-lock-layer-${layer.id}`}>
                  {layer.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5 text-muted-foreground" />}
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onToggleVisible(layer.id)} data-testid={`button-toggle-layer-${layer.id}`}>
                  {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onDuplicate(layer.id)} title="Duplicate" data-testid={`button-duplicate-layer-${layer.id}`}>
                  <Copy className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 w-6 p-0"
                  onClick={() => onMergeDown(layer.id)}
                  disabled={paintIndex <= 0}
                  title="Merge down"
                  data-testid={`button-merge-layer-${layer.id}`}
                >
                  <Merge className="h-3.5 w-3.5" />
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => onDelete(layer.id)} disabled={layers.length <= 1} data-testid={`button-delete-layer-${layer.id}`}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[9px] uppercase text-muted-foreground">Opacity</span>
                <Slider
                  value={[layer.opacity]}
                  min={0}
                  max={1}
                  step={0.05}
                  onValueChange={(v) => onOpacity(layer.id, v[0])}
                  data-testid={`slider-layer-opacity-${layer.id}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
