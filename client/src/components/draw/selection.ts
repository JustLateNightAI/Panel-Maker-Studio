import type { FloatingPixels, Point, Selection } from "./types";
import { cloneCanvas, makeBlankCanvas } from "./layers";

export function selectionBounds(sel: Selection | null): { x: number; y: number; w: number; h: number } | null {
  if (!sel) return null;
  if (sel.kind === "rect") {
    if (sel.w < 1 || sel.h < 1) return null;
    return { x: sel.x, y: sel.y, w: sel.w, h: sel.h };
  }
  if (sel.points.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of sel.points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const x = Math.floor(minX);
  const y = Math.floor(minY);
  const w = Math.ceil(maxX) - x;
  const h = Math.ceil(maxY) - y;
  if (w < 1 || h < 1) return null;
  return { x, y, w, h };
}

export function selectionPath(sel: Selection): Path2D {
  const path = new Path2D();
  if (sel.kind === "rect") {
    path.rect(sel.x, sel.y, sel.w, sel.h);
    return path;
  }
  if (sel.points.length === 0) return path;
  path.moveTo(sel.points[0].x, sel.points[0].y);
  for (let i = 1; i < sel.points.length; i++) {
    path.lineTo(sel.points[i].x, sel.points[i].y);
  }
  path.closePath();
  return path;
}

export function pointInSelection(sel: Selection | null, p: Point, ctx?: CanvasRenderingContext2D | null): boolean {
  if (!sel) return false;
  if (sel.kind === "rect") {
    return p.x >= sel.x && p.x < sel.x + sel.w && p.y >= sel.y && p.y < sel.y + sel.h;
  }
  const path = selectionPath(sel);
  // isPointInPath needs a context in some browsers for winding; Path2D overload is fine in modern browsers
  if (ctx) return ctx.isPointInPath(path, p.x, p.y);
  const c = document.createElement("canvas").getContext("2d");
  return c ? c.isPointInPath(path, p.x, p.y) : false;
}

/** Apply clip for current selection on a 2d context (call inside save/restore). */
export function clipToSelection(ctx: CanvasRenderingContext2D, sel: Selection | null) {
  if (!sel) return;
  const bounds = selectionBounds(sel);
  if (!bounds) return;
  ctx.beginPath();
  if (sel.kind === "rect") {
    ctx.rect(sel.x, sel.y, sel.w, sel.h);
  } else {
    const path = selectionPath(sel);
    ctx.clip(path);
    return;
  }
  ctx.clip();
}

export function clearSelectionOnLayer(layerCanvas: HTMLCanvasElement, sel: Selection) {
  const ctx = layerCanvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  clipToSelection(ctx, sel);
  const b = selectionBounds(sel);
  if (b) ctx.clearRect(b.x, b.y, b.w, b.h);
  ctx.restore();
}

/** Extract pixels from layer within selection into a floating buffer at local 0,0 of bounds. */
export function extractSelectionPixels(
  layerCanvas: HTMLCanvasElement,
  sel: Selection,
  cut: boolean,
): FloatingPixels | null {
  const bounds = selectionBounds(sel);
  if (!bounds) return null;
  const out = makeBlankCanvas(bounds.w, bounds.h);
  const octx = out.getContext("2d");
  if (!octx) return null;

  octx.save();
  octx.translate(-bounds.x, -bounds.y);
  if (sel.kind === "lasso") {
    octx.clip(selectionPath(sel));
  } else {
    octx.beginPath();
    octx.rect(sel.x, sel.y, sel.w, sel.h);
    octx.clip();
  }
  octx.drawImage(layerCanvas, 0, 0);
  octx.restore();

  if (cut) clearSelectionOnLayer(layerCanvas, sel);

  return { canvas: out, x: bounds.x, y: bounds.y };
}

export function commitFloating(layerCanvas: HTMLCanvasElement, floating: FloatingPixels) {
  const ctx = layerCanvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(floating.canvas, floating.x, floating.y);
}

export function drawMarchingAnts(
  ctx: CanvasRenderingContext2D,
  sel: Selection,
  phase: number,
  draftPoints?: Point[],
) {
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.lineDashOffset = -phase;
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#ffffff";
  ctx.beginPath();
  if (draftPoints && draftPoints.length > 0) {
    ctx.moveTo(draftPoints[0].x, draftPoints[0].y);
    for (let i = 1; i < draftPoints.length; i++) ctx.lineTo(draftPoints[i].x, draftPoints[i].y);
  } else if (sel.kind === "rect") {
    ctx.rect(sel.x + 0.5, sel.y + 0.5, sel.w - 1, sel.h - 1);
  } else if (sel.points.length > 1) {
    ctx.moveTo(sel.points[0].x, sel.points[0].y);
    for (let i = 1; i < sel.points.length; i++) ctx.lineTo(sel.points[i].x, sel.points[i].y);
    ctx.closePath();
  }
  ctx.stroke();
  ctx.strokeStyle = "#000000";
  ctx.lineDashOffset = -phase + 4;
  ctx.stroke();
  ctx.restore();
}

export function cloneSelection(sel: Selection | null): Selection | null {
  if (!sel) return null;
  if (sel.kind === "rect") return { ...sel };
  return { kind: "lasso", points: sel.points.map((p) => ({ ...p })) };
}

export function floatingToClipboard(floating: FloatingPixels): FloatingPixels {
  return { canvas: cloneCanvas(floating.canvas), x: floating.x, y: floating.y };
}
