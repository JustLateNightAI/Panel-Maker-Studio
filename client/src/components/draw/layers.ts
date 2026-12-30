import type { CanvasAnchor, DrawLayer, FloatingPixels, LayerSnapshot } from "./types";
import { BG_COLOR } from "./types";
import { anchorOffset } from "./canvas-math";

export function cloneCanvas(source: HTMLCanvasElement, w?: number, h?: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w ?? source.width;
  canvas.height = h ?? source.height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

export function makeBlankCanvas(width: number, height: number, fill?: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  if (fill) {
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, width, height);
    }
  }
  return canvas;
}

export function makeLayer(name: string, width: number, height: number): DrawLayer {
  return {
    id: Date.now() + Math.floor(Math.random() * 10000),
    name,
    visible: true,
    locked: false,
    opacity: 1,
    canvas: makeBlankCanvas(width, height),
  };
}

export function snapshotLayers(layers: DrawLayer[]): LayerSnapshot[] {
  return layers.map((layer) => ({
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    opacity: layer.opacity,
    canvas: cloneCanvas(layer.canvas),
  }));
}

export function restoreLayers(snapshot: LayerSnapshot[]): DrawLayer[] {
  return snapshot.map((layer) => ({
    ...layer,
    canvas: cloneCanvas(layer.canvas),
  }));
}

export function cloneFloating(floating: FloatingPixels | null): FloatingPixels | null {
  if (!floating) return null;
  return {
    canvas: cloneCanvas(floating.canvas),
    x: floating.x,
    y: floating.y,
  };
}

/** Composite base + layers (+ optional floating) onto a target canvas. */
export function compositeTo(
  target: HTMLCanvasElement,
  base: HTMLCanvasElement | null,
  layers: DrawLayer[],
  floating?: FloatingPixels | null,
  bg = BG_COLOR,
) {
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, target.width, target.height);
  if (base) ctx.drawImage(base, 0, 0);
  // layers[0] = bottom, last = top
  for (const layer of layers) {
    if (!layer.visible) continue;
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(layer.canvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  if (floating) {
    ctx.drawImage(floating.canvas, floating.x, floating.y);
  }
}

/** Resize document: scale all layer/base pixels to new size. */
export function scaleDocument(
  layers: DrawLayer[],
  base: HTMLCanvasElement | null,
  newW: number,
  newH: number,
): { layers: DrawLayer[]; base: HTMLCanvasElement | null } {
  const scaleLayer = (layer: DrawLayer): DrawLayer => {
    const next = makeBlankCanvas(newW, newH);
    next.getContext("2d")?.drawImage(layer.canvas, 0, 0, newW, newH);
    return { ...layer, canvas: next };
  };
  let nextBase: HTMLCanvasElement | null = null;
  if (base) {
    nextBase = makeBlankCanvas(newW, newH, BG_COLOR);
    nextBase.getContext("2d")?.drawImage(base, 0, 0, newW, newH);
  }
  return { layers: layers.map(scaleLayer), base: nextBase };
}

/** Canvas size: keep pixel scale, pad/crop with anchor. */
export function reanchorDocument(
  layers: DrawLayer[],
  base: HTMLCanvasElement | null,
  newW: number,
  newH: number,
  anchor: CanvasAnchor,
): { layers: DrawLayer[]; base: HTMLCanvasElement | null } {
  const oldW = layers[0]?.canvas.width ?? newW;
  const oldH = layers[0]?.canvas.height ?? newH;
  const { dx, dy } = anchorOffset(oldW, oldH, newW, newH, anchor);

  const place = (source: HTMLCanvasElement, fillBg?: string) => {
    const next = makeBlankCanvas(newW, newH, fillBg);
    next.getContext("2d")?.drawImage(source, dx, dy);
    return next;
  };

  return {
    layers: layers.map((layer) => ({ ...layer, canvas: place(layer.canvas) })),
    base: base ? place(base, BG_COLOR) : null,
  };
}

/** Crop document to integer bounds (inclusive origin, exclusive end clipped). */
export function cropDocument(
  layers: DrawLayer[],
  base: HTMLCanvasElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
): { layers: DrawLayer[]; base: HTMLCanvasElement | null } {
  const cropOne = (source: HTMLCanvasElement, fillBg?: string) => {
    const next = makeBlankCanvas(w, h, fillBg);
    next.getContext("2d")?.drawImage(source, x, y, w, h, 0, 0, w, h);
    return next;
  };
  return {
    layers: layers.map((layer) => ({ ...layer, canvas: cropOne(layer.canvas) })),
    base: base ? cropOne(base, BG_COLOR) : null,
  };
}

export function mergeLayerDown(layers: DrawLayer[], activeId: number): DrawLayer[] | null {
  const idx = layers.findIndex((l) => l.id === activeId);
  if (idx <= 0) return null;
  const below = layers[idx - 1];
  const above = layers[idx];
  if (below.locked) return null;
  const ctx = below.canvas.getContext("2d");
  if (!ctx) return null;
  ctx.save();
  ctx.globalAlpha = above.opacity;
  ctx.drawImage(above.canvas, 0, 0);
  ctx.restore();
  return layers.filter((l) => l.id !== activeId);
}

export function duplicateLayer(layers: DrawLayer[], id: number): DrawLayer[] {
  const idx = layers.findIndex((l) => l.id === id);
  if (idx < 0) return layers;
  const src = layers[idx];
  const copy: DrawLayer = {
    id: Date.now() + Math.floor(Math.random() * 10000),
    name: `${src.name} copy`,
    visible: src.visible,
    locked: false,
    opacity: src.opacity,
    canvas: cloneCanvas(src.canvas),
  };
  const next = [...layers];
  next.splice(idx + 1, 0, copy);
  return next;
}
