import type { Point } from "./types";
import { MAX_CANVAS_EDGE, MIN_CANVAS_EDGE } from "./types";

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function clampCanvasSize(width: number, height: number): { width: number; height: number } {
  let w = Math.round(width);
  let h = Math.round(height);
  w = clamp(w, MIN_CANVAS_EDGE, MAX_CANVAS_EDGE);
  h = clamp(h, MIN_CANVAS_EDGE, MAX_CANVAS_EDGE);
  const long = Math.max(w, h);
  if (long > MAX_CANVAS_EDGE) {
    const scale = MAX_CANVAS_EDGE / long;
    w = Math.max(MIN_CANVAS_EDGE, Math.round(w * scale));
    h = Math.max(MIN_CANVAS_EDGE, Math.round(h * scale));
  }
  return { width: w, height: h };
}

export function pointFromClient(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  canvasW: number,
  canvasH: number,
): Point {
  return {
    x: ((clientX - rect.left) / rect.width) * canvasW,
    y: ((clientY - rect.top) / rect.height) * canvasH,
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Offset when placing content into a larger/smaller canvas given a 9-point anchor. */
export function anchorOffset(
  oldW: number,
  oldH: number,
  newW: number,
  newH: number,
  anchor: import("./types").CanvasAnchor,
): { dx: number; dy: number } {
  const ax = anchor.includes("w") ? 0 : anchor.includes("e") ? 1 : 0.5;
  const ay = anchor.startsWith("n") ? 0 : anchor.startsWith("s") ? 1 : 0.5;
  // For single-letter anchors like "n","s","e","w","c"
  const xMap: Record<string, number> = { nw: 0, n: 0.5, ne: 1, w: 0, c: 0.5, e: 1, sw: 0, s: 0.5, se: 1 };
  const yMap: Record<string, number> = { nw: 0, n: 0, ne: 0, w: 0.5, c: 0.5, e: 0.5, sw: 1, s: 1, se: 1 };
  const fx = xMap[anchor] ?? ax;
  const fy = yMap[anchor] ?? ay;
  return {
    dx: Math.round((newW - oldW) * fx),
    dy: Math.round((newH - oldH) * fy),
  };
}

export function normalizeRect(x0: number, y0: number, x1: number, y1: number, square = false) {
  let w = x1 - x0;
  let h = y1 - y0;
  if (square) {
    const side = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * side;
    h = Math.sign(h || 1) * side;
  }
  const x = w >= 0 ? x0 : x0 + w;
  const y = h >= 0 ? y0 : y0 + h;
  return { x, y, w: Math.abs(w), h: Math.abs(h) };
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
