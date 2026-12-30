import { makeBlankCanvas } from "./layers";
import type { DrawLayer, SavedDrawing } from "./types";
import { MAX_CANVAS_EDGE } from "./types";

export async function loadCanvasImage(url: string): Promise<HTMLCanvasElement> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("A saved drawing image could not be loaded. Your saved drawing has not been overwritten."));
    image.src = url;
  });
  const canvas = makeBlankCanvas(image.naturalWidth, image.naturalHeight);
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return canvas;
}

export async function restoreDrawing(document: SavedDrawing) {
  if (document.version !== 1 || !Number.isInteger(document.width) || !Number.isInteger(document.height) ||
      document.width < 1 || document.height < 1 || document.width > MAX_CANVAS_EDGE || document.height > MAX_CANVAS_EDGE ||
      !Array.isArray(document.layers) || !document.layers.length) {
    throw new Error("The saved drawing document is invalid.");
  }
  const [base, layers, floatingCanvas] = await Promise.all([
    document.baseImage ? loadCanvasImage(document.baseImage) : null,
    Promise.all(document.layers.map(async ({ imageUrl, ...layer }): Promise<DrawLayer> => ({
      ...layer,
      canvas: await loadCanvasImage(imageUrl),
    }))),
    document.floating ? loadCanvasImage(document.floating.imageUrl) : null,
  ]);
  return {
    base,
    layers,
    floating: floatingCanvas && document.floating ? { canvas: floatingCanvas, x: document.floating.x, y: document.floating.y } : null,
  };
}
