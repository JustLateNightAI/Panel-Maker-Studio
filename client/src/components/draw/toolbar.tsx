import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Brush,
  Eraser,
  Pipette,
  PaintBucket,
  SquareDashedMousePointer,
  Lasso,
  Move,
  Undo2,
  Redo2,
  Trash2,
  ArrowRight,
  Expand,
  Scaling,
  Crop,
} from "lucide-react";
import type { Tool } from "./types";
import { PALETTE, SIZE_PRESETS } from "./types";

type Props = {
  tool: Tool;
  setTool: (t: Tool) => void;
  color: string;
  setColor: (c: string) => void;
  size: number;
  setSize: (n: number) => void;
  opacity: number;
  setOpacity: (n: number) => void;
  smoothing: number;
  setSmoothing: (n: number) => void;
  fillTolerance: number;
  setFillTolerance: (n: number) => void;
  historyCount: number;
  redoCount: number;
  hasSelection: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onClearLayer: () => void;
  onSend: (target: "img2img" | "inpaint") => void;
  onCanvasSize: () => void;
  onImageSize: () => void;
  onCropToSelection: () => void;
  onPresetSize: (w: number, h: number, mode: "canvas" | "image") => void;
  onMatchBase?: () => void;
  hasBase: boolean;
};

const TOOLS: { id: Tool; label: string; icon: React.ReactNode; testId: string }[] = [
  { id: "brush", label: "Brush (B)", icon: <Brush className="h-3.5 w-3.5" />, testId: "button-tool-brush" },
  { id: "eraser", label: "Eraser (E)", icon: <Eraser className="h-3.5 w-3.5" />, testId: "button-tool-eraser" },
  { id: "select-rect", label: "Rect select (M)", icon: <SquareDashedMousePointer className="h-3.5 w-3.5" />, testId: "button-tool-select-rect" },
  { id: "select-lasso", label: "Lasso (L)", icon: <Lasso className="h-3.5 w-3.5" />, testId: "button-tool-select-lasso" },
  { id: "move", label: "Move (V)", icon: <Move className="h-3.5 w-3.5" />, testId: "button-tool-move" },
  { id: "fill", label: "Fill (G)", icon: <PaintBucket className="h-3.5 w-3.5" />, testId: "button-tool-fill" },
  { id: "picker", label: "Eyedropper (I)", icon: <Pipette className="h-3.5 w-3.5" />, testId: "button-tool-picker" },
];

export function DrawToolbar(p: Props) {
  const showBrush = p.tool === "brush" || p.tool === "eraser";
  const showFill = p.tool === "fill";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-border overflow-hidden flex-wrap">
          {TOOLS.map((t) => (
            <Button
              key={t.id}
              type="button"
              variant={p.tool === t.id ? "default" : "ghost"}
              size="sm"
              className="h-8 rounded-none px-2"
              title={t.label}
              onClick={() => p.setTool(t.id)}
              data-testid={t.testId}
            >
              {t.icon}
              <span className="ml-1 hidden sm:inline text-[11px]">{t.label.split(" ")[0]}</span>
            </Button>
          ))}
        </div>

        {showBrush && (
          <>
            <ToolSlider label="Size" value={p.size} setValue={p.setSize} min={1} max={96} step={1} testId="slider-brush-size" />
            <ToolSlider label="Opacity" value={p.opacity} setValue={p.setOpacity} min={0.05} max={1} step={0.05} testId="slider-brush-opacity" />
            <ToolSlider label="Smooth" value={p.smoothing} setValue={p.setSmoothing} min={0} max={0.9} step={0.05} testId="slider-brush-smoothing" />
          </>
        )}
        {showFill && (
          <>
            <ToolSlider label="Opacity" value={p.opacity} setValue={p.setOpacity} min={0.05} max={1} step={0.05} testId="slider-fill-opacity" />
            <ToolSlider label="Tolerance" value={p.fillTolerance} setValue={p.setFillTolerance} min={0} max={100} step={1} testId="slider-fill-tolerance" />
          </>
        )}

        {(p.tool === "brush" || p.tool === "fill" || p.tool === "picker") && (
          <div className="flex flex-wrap items-center gap-1 px-2 py-1 rounded-md border border-border bg-card/60">
            <span className="text-[10px] uppercase tracking-widest text-muted-foreground mr-1">Color</span>
            {PALETTE.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`color ${c}`}
                onClick={() => {
                  p.setColor(c);
                  if (p.tool === "picker") p.setTool("brush");
                }}
                className={`h-5 w-5 rounded-sm border ${p.color === c ? "ring-2 ring-vermillion" : "border-border"}`}
                style={{ background: c }}
                data-testid={`button-color-${c.replace("#", "")}`}
              />
            ))}
            <label className="ml-1 flex items-center gap-1 text-[10px] uppercase tracking-widest text-muted-foreground">
              Wheel
              <input
                type="color"
                value={p.color}
                onChange={(e) => {
                  p.setColor(e.target.value);
                  if (p.tool === "picker") p.setTool("brush");
                }}
                className="h-9 w-9 rounded-full overflow-hidden bg-transparent border border-border cursor-pointer"
                data-testid="input-color-wheel"
              />
            </label>
          </div>
        )}

        <Button type="button" variant="outline" size="sm" className="h-8" onClick={p.onUndo} disabled={p.historyCount === 0} data-testid="button-draw-undo">
          <Undo2 className="h-3.5 w-3.5 mr-1" /> Undo
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-8" onClick={p.onRedo} disabled={p.redoCount === 0} data-testid="button-draw-redo">
          <Redo2 className="h-3.5 w-3.5 mr-1" /> Redo
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-8" onClick={p.onClearLayer} data-testid="button-clear-layer">
          <Trash2 className="h-3.5 w-3.5 mr-1" /> Clear layer
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="h-8" data-testid="button-canvas-menu">
              <Expand className="h-3.5 w-3.5 mr-1" /> Canvas
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            <DropdownMenuItem onClick={p.onCanvasSize} data-testid="menu-canvas-size">
              <Expand className="h-3.5 w-3.5 mr-2" /> Canvas size…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={p.onImageSize} data-testid="menu-image-size">
              <Scaling className="h-3.5 w-3.5 mr-2" /> Image size…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={p.onCropToSelection} disabled={!p.hasSelection} data-testid="menu-crop-selection">
              <Crop className="h-3.5 w-3.5 mr-2" /> Crop to selection
            </DropdownMenuItem>
            {p.hasBase && p.onMatchBase && (
              <DropdownMenuItem onClick={p.onMatchBase} data-testid="menu-match-base">
                Match base image size
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {SIZE_PRESETS.map((preset) => (
              <DropdownMenuItem
                key={preset.label}
                className="font-mono text-xs"
                onClick={() => p.onPresetSize(preset.width, preset.height, "canvas")}
              >
                Canvas {preset.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto" />
        <Button type="button" size="sm" className="h-8 bg-vermillion text-primary-foreground hover:bg-vermillion/90" onClick={() => p.onSend("img2img")} data-testid="button-send-touchup-img2img">
          <ArrowRight className="h-3.5 w-3.5 mr-1" /> Send to img2img
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => p.onSend("inpaint")} data-testid="button-send-touchup-inpaint">
          <ArrowRight className="h-3.5 w-3.5 mr-1" /> Send to inpainting
        </Button>
      </div>
    </div>
  );
}

function ToolSlider({
  label,
  value,
  setValue,
  min,
  max,
  step,
  testId,
}: {
  label: string;
  value: number;
  setValue: (v: number) => void;
  min: number;
  max: number;
  step: number;
  testId: string;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1 rounded-md border border-border bg-card/60">
      <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</span>
      <div className="w-24">
        <Slider value={[value]} min={min} max={max} step={step} onValueChange={(v) => setValue(v[0])} data-testid={testId} />
      </div>
      <span className="font-mono text-xs w-8 text-right">{step < 1 ? value.toFixed(2) : value}</span>
    </div>
  );
}
