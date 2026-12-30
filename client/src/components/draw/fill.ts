import type { Selection } from "./types";
import { hexToRgb } from "./canvas-math";
import { pointInSelection } from "./selection";

/**
 * Flood fill on layer ImageData. Tolerance 0–100 maps to max channel delta 0–255.
 * Optionally restricted to selection.
 */
export function floodFill(
  canvas: HTMLCanvasElement,
  startX: number,
  startY: number,
  fillHex: string,
  tolerance: number,
  selection: Selection | null,
  opacity = 1,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const x0 = Math.floor(startX);
  const y0 = Math.floor(startY);
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return;
  if (selection && !pointInSelection(selection, { x: x0, y: y0 }, ctx)) return;

  const image = ctx.getImageData(0, 0, w, h);
  const data = image.data;
  const i0 = (y0 * w + x0) * 4;
  const tr = data[i0];
  const tg = data[i0 + 1];
  const tb = data[i0 + 2];
  const ta = data[i0 + 3];

  const { r: fr, g: fg, b: fb } = hexToRgb(fillHex);
  const fa = Math.round(255 * opacity);
  const tol = Math.round((tolerance / 100) * 255);

  // Already same color (opaque match)
  if (Math.abs(tr - fr) <= 0 && Math.abs(tg - fg) <= 0 && Math.abs(tb - fb) <= 0 && ta === fa && tol === 0) {
    return;
  }

  const match = (i: number) => {
    const dr = Math.abs(data[i] - tr);
    const dg = Math.abs(data[i + 1] - tg);
    const db = Math.abs(data[i + 2] - tb);
    const da = Math.abs(data[i + 3] - ta);
    return dr <= tol && dg <= tol && db <= tol && da <= tol;
  };

  const visited = new Uint8Array(w * h);
  const stack: number[] = [x0, y0];

  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const idx = y * w + x;
    if (visited[idx]) continue;
    if (selection && !pointInSelection(selection, { x, y }, ctx)) continue;
    const pi = idx * 4;
    if (!match(pi)) continue;
    visited[idx] = 1;

    // blend fill with opacity
    if (opacity >= 1) {
      data[pi] = fr;
      data[pi + 1] = fg;
      data[pi + 2] = fb;
      data[pi + 3] = 255;
    } else {
      const a = opacity;
      const inv = 1 - a;
      const srcA = data[pi + 3] / 255;
      const outA = a + srcA * inv;
      data[pi] = Math.round((fr * a + data[pi] * srcA * inv) / (outA || 1));
      data[pi + 1] = Math.round((fg * a + data[pi + 1] * srcA * inv) / (outA || 1));
      data[pi + 2] = Math.round((fb * a + data[pi + 2] * srcA * inv) / (outA || 1));
      data[pi + 3] = Math.round(outA * 255);
    }

    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
  }

  ctx.putImageData(image, 0, 0);
}
