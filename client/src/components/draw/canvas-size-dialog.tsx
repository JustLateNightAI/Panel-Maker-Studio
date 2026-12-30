import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import type { CanvasAnchor } from "./types";
import { MAX_CANVAS_EDGE, MIN_CANVAS_EDGE, SIZE_PRESETS } from "./types";
import { clampCanvasSize } from "./canvas-math";

const ANCHORS: CanvasAnchor[] = ["nw", "n", "ne", "w", "c", "e", "sw", "s", "se"];

type Mode = "canvas-size" | "image-size";

type Props = {
  open: boolean;
  mode: Mode;
  currentW: number;
  currentH: number;
  onOpenChange: (open: boolean) => void;
  onApplyCanvasSize: (w: number, h: number, anchor: CanvasAnchor) => void;
  onApplyImageSize: (w: number, h: number) => void;
};

export function CanvasSizeDialog({
  open,
  mode,
  currentW,
  currentH,
  onOpenChange,
  onApplyCanvasSize,
  onApplyImageSize,
}: Props) {
  const [width, setWidth] = useState(currentW);
  const [height, setHeight] = useState(currentH);
  const [lockAspect, setLockAspect] = useState(true);
  const [anchor, setAnchor] = useState<CanvasAnchor>("c");
  const aspect = currentW / currentH || 1;

  useEffect(() => {
    if (open) {
      setWidth(currentW);
      setHeight(currentH);
      setAnchor("c");
      setLockAspect(mode === "image-size");
    }
  }, [open, currentW, currentH, mode]);

  const setW = (v: number) => {
    setWidth(v);
    if (lockAspect && mode === "image-size") {
      setHeight(Math.round(v / aspect));
    }
  };

  const setH = (v: number) => {
    setHeight(v);
    if (lockAspect && mode === "image-size") {
      setWidth(Math.round(v * aspect));
    }
  };

  const apply = () => {
    const sized = clampCanvasSize(width, height);
    if (mode === "canvas-size") onApplyCanvasSize(sized.width, sized.height, anchor);
    else onApplyImageSize(sized.width, sized.height);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-canvas-size">
        <DialogHeader>
          <DialogTitle>{mode === "canvas-size" ? "Canvas Size" : "Image Size"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3 py-2">
          <p className="text-xs text-muted-foreground">
            {mode === "canvas-size"
              ? "Change document size without scaling content. Extra area is empty; shrinking clips."
              : "Scale all layers and the background to the new size."}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Width</Label>
              <Input
                type="number"
                min={MIN_CANVAS_EDGE}
                max={MAX_CANVAS_EDGE}
                value={width}
                onChange={(e) => setW(Number(e.target.value) || MIN_CANVAS_EDGE)}
                className="h-8 font-mono text-xs"
                data-testid="input-canvas-width"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Height</Label>
              <Input
                type="number"
                min={MIN_CANVAS_EDGE}
                max={MAX_CANVAS_EDGE}
                value={height}
                onChange={(e) => setH(Number(e.target.value) || MIN_CANVAS_EDGE)}
                className="h-8 font-mono text-xs"
                data-testid="input-canvas-height"
              />
            </div>
          </div>
          {mode === "image-size" && (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={lockAspect} onCheckedChange={(v) => setLockAspect(Boolean(v))} />
              Lock aspect ratio
            </label>
          )}
          {mode === "canvas-size" && (
            <div className="space-y-1">
              <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Anchor</Label>
              <div className="grid grid-cols-3 gap-1 w-28">
                {ANCHORS.map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setAnchor(a)}
                    className={`h-7 rounded border text-[10px] font-mono uppercase ${
                      anchor === a ? "border-vermillion bg-vermillion/20" : "border-border bg-background/60"
                    }`}
                    data-testid={`button-anchor-${a}`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-1">
            {SIZE_PRESETS.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-[10px] font-mono"
                onClick={() => {
                  setWidth(p.width);
                  setHeight(p.height);
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <p className="text-[10px] text-muted-foreground font-mono">
            Max edge {MAX_CANVAS_EDGE}px · current {currentW}×{currentH}
          </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" className="bg-vermillion text-primary-foreground hover:bg-vermillion/90" onClick={apply} data-testid="button-apply-canvas-size">
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
