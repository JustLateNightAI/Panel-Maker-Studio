export type Tool =
  | "brush"
  | "eraser"
  | "picker"
  | "fill"
  | "select-rect"
  | "select-lasso"
  | "move";

export type SendTarget = "img2img" | "inpaint";

export type Point = { x: number; y: number };

export type DrawLayer = {
  id: number;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  canvas: HTMLCanvasElement;
};

export type LayerSnapshot = Pick<DrawLayer, "id" | "name" | "visible" | "locked" | "opacity" | "canvas">;

export type Selection =
  | { kind: "rect"; x: number; y: number; w: number; h: number }
  | { kind: "lasso"; points: Point[] };

export type FloatingPixels = {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
};

export type HistoryEntry = {
  layers: LayerSnapshot[];
  canvasW: number;
  canvasH: number;
  baseCanvas: HTMLCanvasElement | null;
  selection: Selection | null;
  floating: FloatingPixels | null;
};

export type CanvasAnchor =
  | "nw" | "n" | "ne"
  | "w" | "c" | "e"
  | "sw" | "s" | "se";

export type DrawCanvasProps = {
  baseImage: string | null;
  onSend: (dataUrl: string, target: SendTarget) => void;
  initialDocument?: SavedDrawing | null;
  documentKey?: number;
  active?: boolean;
  defaultWidth?: number;
  defaultHeight?: number;
};

/** JSON-safe document. Image URLs may be data URLs or persisted local assets. */
export type SavedDrawing = {
  version: 1;
  width: number;
  height: number;
  baseImage: string | null;
  baseNatural: { w: number; h: number } | null;
  activeLayerId: number | null;
  layers: Array<Pick<DrawLayer, "id" | "name" | "visible" | "locked" | "opacity"> & { imageUrl: string }>;
  selection: Selection | null;
  floating: { imageUrl: string; x: number; y: number } | null;
};

export type DrawCanvasHandle = { capture: () => SavedDrawing };

export const BG_COLOR = "#1a1820";
export const MAX_CANVAS_EDGE = 2048;
export const MIN_CANVAS_EDGE = 64;
export const HISTORY_LIMIT = 15;
export const PALETTE = ["#0a0a0d", "#e9e6df", "#e63462", "#f6c453", "#7ad7f0", "#b8a4ff", "#ff8e3c", "#437a22"];

export const SIZE_PRESETS: { label: string; width: number; height: number }[] = [
  { label: "768×1024", width: 768, height: 1024 },
  { label: "1024×1024", width: 1024, height: 1024 },
  { label: "1024×768", width: 1024, height: 768 },
  { label: "512×768", width: 512, height: 768 },
  { label: "1216×832", width: 1216, height: 832 },
  { label: "832×1216", width: 832, height: 1216 },
];
