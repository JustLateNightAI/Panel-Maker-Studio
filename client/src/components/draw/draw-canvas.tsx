import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type {
  CanvasAnchor,
  DrawCanvasProps,
  DrawCanvasHandle,
  DrawLayer,
  FloatingPixels,
  HistoryEntry,
  Point,
  Selection,
  SendTarget,
  Tool,
} from "./types";
import { BG_COLOR, HISTORY_LIMIT } from "./types";
import { clampCanvasSize, normalizeRect, pointFromClient, rgbToHex } from "./canvas-math";
import {
  cloneCanvas,
  cloneFloating,
  compositeTo,
  cropDocument,
  duplicateLayer,
  makeBlankCanvas,
  makeLayer,
  mergeLayerDown,
  reanchorDocument,
  restoreLayers,
  scaleDocument,
  snapshotLayers,
} from "./layers";
import {
  clearSelectionOnLayer,
  cloneSelection,
  commitFloating,
  drawMarchingAnts,
  extractSelectionPixels,
  floatingToClipboard,
  pointInSelection,
  selectionBounds,
  clipToSelection,
} from "./selection";
import { floodFill } from "./fill";
import { DrawToolbar } from "./toolbar";
import { LayersPanel } from "./layers-panel";
import { CanvasSizeDialog } from "./canvas-size-dialog";
import { useDrawShortcuts } from "./use-draw-shortcuts";
import { restoreDrawing } from "./persistence";

export const DrawCanvas = forwardRef<DrawCanvasHandle, DrawCanvasProps>(function DrawCanvas({
  baseImage,
  onSend,
  initialDocument = null,
  documentKey = 0,
  active = true,
  defaultWidth = 768,
  defaultHeight = 1024,
}, ref) {
  const documentReadyRef = useRef(false);
  const displayRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const layersRef = useRef<DrawLayer[]>([]);
  const selectionRef = useRef<Selection | null>(null);
  const floatingRef = useRef<FloatingPixels | null>(null);
  const clipboardRef = useRef<FloatingPixels | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const redoRef = useRef<HistoryEntry[]>([]);
  const drawingRef = useRef(false);
  const panningRef = useRef(false);
  const movingRef = useRef(false);
  const selectStartRef = useRef<Point | null>(null);
  const lassoDraftRef = useRef<Point[]>([]);
  const lastPtRef = useRef<Point | null>(null);
  const smoothPtRef = useRef<Point | null>(null);
  const panStartRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const moveStartRef = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);
  const antsPhaseRef = useRef(0);
  const sizeRef = useRef({ w: defaultWidth, h: defaultHeight });
  const baseNaturalRef = useRef<{ w: number; h: number } | null>(null);
  const activeLayerIdRef = useRef<number | null>(null);
  const toolRef = useRef<Tool>("brush");
  const sizeBrushRef = useRef(8);
  const opacityRef = useRef(1);
  const smoothingRef = useRef(0.35);
  const colorRef = useRef("#e63462");
  const fillTolRef = useRef(32);

  const initial = clampCanvasSize(defaultWidth, defaultHeight);
  const [canvasW, setCanvasW] = useState(initial.width);
  const [canvasH, setCanvasH] = useState(initial.height);
  const [tool, setTool] = useState<Tool>("brush");
  const [color, setColor] = useState("#e63462");
  const [size, setSize] = useState(8);
  const [opacity, setOpacity] = useState(1);
  const [smoothing, setSmoothing] = useState(0.35);
  const [fillTolerance, setFillTolerance] = useState(32);
  const [layers, setLayers] = useState<DrawLayer[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [floating, setFloating] = useState<FloatingPixels | null>(null);
  const [historyCount, setHistoryCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [hasBase, setHasBase] = useState(false);
  const [sizeDialog, setSizeDialog] = useState<{ open: boolean; mode: "canvas-size" | "image-size" }>({
    open: false,
    mode: "canvas-size",
  });
  const [statusHint, setStatusHint] = useState("");

  sizeRef.current = { w: canvasW, h: canvasH };
  selectionRef.current = selection;
  floatingRef.current = floating;
  activeLayerIdRef.current = activeLayerId;
  toolRef.current = tool;
  sizeBrushRef.current = size;
  opacityRef.current = opacity;
  smoothingRef.current = smoothing;
  colorRef.current = color;
  fillTolRef.current = fillTolerance;

  useImperativeHandle(ref, () => ({
    capture: () => {
      if (!documentReadyRef.current) throw new Error("The drawing is still loading or could not be restored. Wait before saving or switching comics.");
      return {
        version: 1,
        width: sizeRef.current.w,
        height: sizeRef.current.h,
        baseImage: baseRef.current?.toDataURL("image/png") ?? null,
        baseNatural: baseNaturalRef.current,
        activeLayerId: activeLayerIdRef.current,
        layers: layersRef.current.map(({ canvas, ...layer }) => ({ ...layer, imageUrl: canvas.toDataURL("image/png") })),
        selection: cloneSelection(selectionRef.current),
        floating: floatingRef.current ? { imageUrl: floatingRef.current.canvas.toDataURL("image/png"), x: floatingRef.current.x, y: floatingRef.current.y } : null,
      };
    },
  }), []);

  const refreshUndoState = () => {
    setHistoryCount(historyRef.current.length);
    setRedoCount(redoRef.current.length);
  };

  const captureEntry = (): HistoryEntry => ({
    layers: snapshotLayers(layersRef.current),
    canvasW: sizeRef.current.w,
    canvasH: sizeRef.current.h,
    baseCanvas: baseRef.current ? cloneCanvas(baseRef.current) : null,
    selection: cloneSelection(selectionRef.current),
    floating: cloneFloating(floatingRef.current),
  });

  const pushHistory = useCallback(() => {
    historyRef.current = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), captureEntry()];
    redoRef.current = [];
    refreshUndoState();
  }, []);

  const applyDocument = (
    nextLayers: DrawLayer[],
    nextBase: HTMLCanvasElement | null,
    w: number,
    h: number,
    nextSel: Selection | null = null,
    nextFloat: FloatingPixels | null = null,
  ) => {
    layersRef.current = nextLayers;
    baseRef.current = nextBase;
    setHasBase(Boolean(nextBase));
    setLayers([...nextLayers]);
    setActiveLayerId((current) =>
      nextLayers.some((l) => l.id === current) ? current : nextLayers[nextLayers.length - 1]?.id ?? null,
    );
    setCanvasW(w);
    setCanvasH(h);
    sizeRef.current = { w, h };
    setSelection(nextSel);
    selectionRef.current = nextSel;
    setFloating(nextFloat);
    floatingRef.current = nextFloat;
    const display = displayRef.current;
    if (display) {
      display.width = w;
      display.height = h;
    }
    requestAnimationFrame(redraw);
  };

  const restoreEntry = (entry: HistoryEntry) => {
    applyDocument(
      restoreLayers(entry.layers),
      entry.baseCanvas ? cloneCanvas(entry.baseCanvas) : null,
      entry.canvasW,
      entry.canvasH,
      cloneSelection(entry.selection),
      cloneFloating(entry.floating),
    );
  };

  const undo = useCallback(() => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    redoRef.current.push(captureEntry());
    restoreEntry(previous);
    refreshUndoState();
  }, []);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    historyRef.current.push(captureEntry());
    restoreEntry(next);
    refreshUndoState();
  }, []);

  const redraw = useCallback(() => {
    const display = displayRef.current;
    const ctx = display?.getContext("2d");
    if (!display || !ctx) return;
    const { w, h } = sizeRef.current;
    compositeTo(display, baseRef.current, layersRef.current, floatingRef.current);
    const sel = selectionRef.current;
    if (sel || lassoDraftRef.current.length > 0) {
      if (sel) drawMarchingAnts(ctx, sel, antsPhaseRef.current);
      else if (lassoDraftRef.current.length > 1) {
        drawMarchingAnts(
          ctx,
          { kind: "lasso", points: lassoDraftRef.current },
          antsPhaseRef.current,
          lassoDraftRef.current,
        );
      }
    }
    // suppress unused
    void w;
    void h;
  }, []);

  // Marching ants animation
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last > 50) {
        antsPhaseRef.current = (antsPhaseRef.current + 1) % 16;
        if (selectionRef.current || lassoDraftRef.current.length > 0) redraw();
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [redraw, active]);

  const syncLayers = (next: DrawLayer[]) => {
    layersRef.current = next;
    setLayers([...next]);
    setActiveLayerId((current) =>
      next.some((l) => l.id === current) ? current : next[next.length - 1]?.id ?? null,
    );
    requestAnimationFrame(redraw);
  };

  const getActiveLayer = () =>
    layersRef.current.find((l) => l.id === activeLayerIdRef.current) ||
    layersRef.current[layersRef.current.length - 1];

  // Initialize / reload base image
  useEffect(() => {
    let cancelled = false;
    documentReadyRef.current = false;
    setStatusHint("");
    if (initialDocument) {
      void restoreDrawing(initialDocument).then(({ base, layers, floating }) => {
        if (cancelled) return;
        historyRef.current = [];
        redoRef.current = [];
        refreshUndoState();
        baseNaturalRef.current = initialDocument.baseNatural;
        applyDocument(layers, base, initialDocument.width, initialDocument.height, cloneSelection(initialDocument.selection), floating);
        setActiveLayerId(initialDocument.activeLayerId);
        documentReadyRef.current = true;
      }).catch((error) => { if (!cancelled) setStatusHint(error.message); });
      return () => { cancelled = true; };
    }
    const sized = clampCanvasSize(defaultWidth, defaultHeight);
    let w = sized.width;
    let h = sized.height;

    const initLayers = (cw: number, ch: number, base: HTMLCanvasElement | null) => {
      if (cancelled) return;
      const first = makeLayer("Layer 1", cw, ch);
      historyRef.current = [];
      redoRef.current = [];
      refreshUndoState();
      setZoom(1);
      setPan({ x: 0, y: 0 });
      applyDocument([first], base, cw, ch, null, null);
      documentReadyRef.current = true;
    };

    if (baseImage) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (cancelled) return;
        const clamped = clampCanvasSize(img.naturalWidth || img.width, img.naturalHeight || img.height);
        w = clamped.width;
        h = clamped.height;
        baseNaturalRef.current = { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
        const baseCanvas = makeBlankCanvas(w, h, BG_COLOR);
        const bctx = baseCanvas.getContext("2d");
        if (bctx) {
          // Fit image into canvas (usually 1:1 after clamp)
          const r = Math.min(w / img.width, h / img.height);
          const dw = img.width * r;
          const dh = img.height * r;
          bctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        }
        initLayers(w, h, baseCanvas);
      };
      img.onerror = () => { if (!cancelled) setStatusHint("The drawing's base image could not be loaded. Try opening it again."); };
      img.src = baseImage;
    } else {
      baseNaturalRef.current = null;
      initLayers(w, h, null);
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseImage, initialDocument, documentKey]);

  const commitFloatingIfAny = (targetLayer?: DrawLayer) => {
    const f = floatingRef.current;
    if (!f) return;
    const layer = targetLayer || getActiveLayer();
    if (!layer || layer.locked) return;
    commitFloating(layer.canvas, f);
    setFloating(null);
    floatingRef.current = null;
  };

  const deselect = useCallback(() => {
    if (floatingRef.current) {
      pushHistory();
      commitFloatingIfAny();
    }
    setSelection(null);
    selectionRef.current = null;
    lassoDraftRef.current = [];
    redraw();
  }, [pushHistory, redraw]);

  const sampleColor = (p: Point) => {
    const ctx = displayRef.current?.getContext("2d");
    if (!ctx) return;
    // sample after composite without ants: temporary
    compositeTo(displayRef.current!, baseRef.current, layersRef.current, floatingRef.current);
    const pixel = ctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
    setColor(rgbToHex(pixel[0], pixel[1], pixel[2]));
    setTool("brush");
    redraw();
  };

  const paintStroke = (from: Point, to: Point) => {
    const layer = getActiveLayer();
    if (!layer || layer.locked) return;
    const ctx = layer.canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    clipToSelection(ctx, selectionRef.current);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = sizeBrushRef.current;
    if (toolRef.current === "eraser") {
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = opacityRef.current;
      ctx.strokeStyle = "rgba(0,0,0,1)";
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = opacityRef.current;
      ctx.strokeStyle = colorRef.current;
    }
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
    redraw();
  };

  const ptFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = displayRef.current!;
    const rect = c.getBoundingClientRect();
    return pointFromClient(e.clientX, e.clientY, rect, sizeRef.current.w, sizeRef.current.h);
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!documentReadyRef.current) return;
    if (spaceDown && zoom > 1) {
      panningRef.current = true;
      panStartRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const p = ptFromEvent(e);

    const currentTool = toolRef.current;

    if (currentTool === "picker") {
      sampleColor(p);
      return;
    }

    if (currentTool === "fill") {
      const layer = getActiveLayer();
      if (!layer || layer.locked) {
        setStatusHint("Active layer is locked");
        return;
      }
      pushHistory();
      floodFill(layer.canvas, p.x, p.y, colorRef.current, fillTolRef.current, selectionRef.current, opacityRef.current);
      redraw();
      return;
    }

    if (currentTool === "select-rect") {
      // Commit floating before new selection
      if (floatingRef.current) {
        pushHistory();
        commitFloatingIfAny();
      }
      selectStartRef.current = p;
      drawingRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (currentTool === "select-lasso") {
      if (floatingRef.current) {
        pushHistory();
        commitFloatingIfAny();
      }
      lassoDraftRef.current = [p];
      drawingRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (currentTool === "move") {
      const sel = selectionRef.current;
      const hasFloat = Boolean(floatingRef.current);
      const inside = hasFloat
        ? (() => {
            const f = floatingRef.current!;
            return p.x >= f.x && p.x < f.x + f.canvas.width && p.y >= f.y && p.y < f.y + f.canvas.height;
          })()
        : pointInSelection(sel, p, displayRef.current?.getContext("2d"));

      if (!inside && !hasFloat) {
        setStatusHint("Click inside a selection to move");
        return;
      }

      const layer = getActiveLayer();
      if (!hasFloat) {
        if (!layer || layer.locked || !sel) {
          setStatusHint("Cannot move: locked layer or no selection");
          return;
        }
        pushHistory();
        const extracted = extractSelectionPixels(layer.canvas, sel, true);
        if (!extracted) return;
        setFloating(extracted);
        floatingRef.current = extracted;
        // keep selection bounds following? update selection to match floating rect
        const b = selectionBounds(sel);
        if (b) {
          const nextSel: Selection = { kind: "rect", x: b.x, y: b.y, w: b.w, h: b.h };
          setSelection(nextSel);
          selectionRef.current = nextSel;
        }
        redraw();
      }

      movingRef.current = true;
      const f = floatingRef.current!;
      moveStartRef.current = { x: p.x, y: p.y, fx: f.x, fy: f.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // brush / eraser
    const layer = getActiveLayer();
    if (!layer || layer.locked) {
      setStatusHint("Active layer is locked");
      return;
    }
    pushHistory();
    drawingRef.current = true;
    lastPtRef.current = p;
    smoothPtRef.current = p;
    e.currentTarget.setPointerCapture(e.pointerId);
    paintStroke(p, p);
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (panningRef.current && panStartRef.current) {
      setPan({
        x: panStartRef.current.px + e.clientX - panStartRef.current.x,
        y: panStartRef.current.py + e.clientY - panStartRef.current.y,
      });
      return;
    }

    const p = ptFromEvent(e);

    if (movingRef.current && floatingRef.current && moveStartRef.current) {
      const dx = p.x - moveStartRef.current.x;
      const dy = p.y - moveStartRef.current.y;
      const next: FloatingPixels = {
        canvas: floatingRef.current.canvas,
        x: moveStartRef.current.fx + dx,
        y: moveStartRef.current.fy + dy,
      };
      floatingRef.current = next;
      setFloating(next);
      // move selection rect with floating
      const b = { x: next.x, y: next.y, w: next.canvas.width, h: next.canvas.height };
      const nextSel: Selection = { kind: "rect", ...b };
      selectionRef.current = nextSel;
      setSelection(nextSel);
      redraw();
      return;
    }

    if (!drawingRef.current) return;

    const currentTool = toolRef.current;

    if (currentTool === "select-rect" && selectStartRef.current) {
      const square = e.shiftKey;
      const r = normalizeRect(selectStartRef.current.x, selectStartRef.current.y, p.x, p.y, square);
      const next: Selection = { kind: "rect", ...r };
      selectionRef.current = next;
      setSelection(next);
      redraw();
      return;
    }

    if (currentTool === "select-lasso") {
      const pts = lassoDraftRef.current;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 1.5) {
        lassoDraftRef.current = [...pts, p];
        redraw();
      }
      return;
    }

    if (currentTool === "brush" || currentTool === "eraser") {
      const raw = p;
      const previous = smoothPtRef.current || lastPtRef.current || raw;
      const follow = 1 - smoothingRef.current;
      const smoothed = {
        x: previous.x + (raw.x - previous.x) * follow,
        y: previous.y + (raw.y - previous.y) * follow,
      };
      paintStroke(lastPtRef.current || smoothed, smoothed);
      lastPtRef.current = smoothed;
      smoothPtRef.current = smoothed;
    }
  };

  const onUp = () => {
    if (toolRef.current === "select-lasso" && drawingRef.current && lassoDraftRef.current.length >= 3) {
      const next: Selection = { kind: "lasso", points: [...lassoDraftRef.current] };
      selectionRef.current = next;
      setSelection(next);
      lassoDraftRef.current = [];
      redraw();
    } else if (toolRef.current === "select-lasso") {
      lassoDraftRef.current = [];
    }

    drawingRef.current = false;
    panningRef.current = false;
    movingRef.current = false;
    lastPtRef.current = null;
    smoothPtRef.current = null;
    panStartRef.current = null;
    selectStartRef.current = null;
    moveStartRef.current = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const direction = e.deltaY < 0 ? 1 : -1;
    const nextZoom = Math.max(1, Math.min(5, Number((zoom + direction * 0.15).toFixed(2))));
    setZoom(nextZoom);
    if (nextZoom === 1) setPan({ x: 0, y: 0 });
  };

  // Layer ops
  const addLayer = () => {
    pushHistory();
    const next = [...layersRef.current, makeLayer(`Layer ${layersRef.current.length + 1}`, canvasW, canvasH)];
    syncLayers(next);
    setActiveLayerId(next[next.length - 1].id);
  };

  const deleteLayer = (id: number) => {
    if (layersRef.current.length <= 1) return;
    pushHistory();
    syncLayers(layersRef.current.filter((l) => l.id !== id));
  };

  const updateLayer = (id: number, patch: Partial<Pick<DrawLayer, "visible" | "opacity" | "name" | "locked">>) => {
    // opacity/visibility/name don't need full history every slider tick — only lock/name via explicit
    syncLayers(layersRef.current.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const clearLayer = () => {
    const layer = getActiveLayer();
    if (!layer || layer.locked) {
      setStatusHint("Cannot clear locked layer");
      return;
    }
    pushHistory();
    layer.canvas.getContext("2d")?.clearRect(0, 0, canvasW, canvasH);
    redraw();
  };

  const moveLayer = (dragId: number, targetId: number) => {
    if (dragId === targetId) return;
    // drag/target are from UI order (top-first). Map to paint array indices.
    const current = layersRef.current;
    const from = current.findIndex((l) => l.id === dragId);
    const to = current.findIndex((l) => l.id === targetId);
    if (from < 0 || to < 0) return;
    pushHistory();
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    syncLayers(next);
  };

  const onDuplicate = (id: number) => {
    pushHistory();
    const next = duplicateLayer(layersRef.current, id);
    syncLayers(next);
    const copy = next.find((l) => l.name.endsWith(" copy") && l.id !== id);
    if (copy) setActiveLayerId(copy.id);
  };

  const onMergeDown = (id: number) => {
    pushHistory();
    const next = mergeLayerDown(layersRef.current, id);
    if (!next) {
      historyRef.current.pop();
      refreshUndoState();
      setStatusHint("Cannot merge (bottom layer or locked below)");
      return;
    }
    syncLayers(next);
  };

  const rasterizeBase = () => {
    if (!baseRef.current) return;
    pushHistory();
    const bg = makeLayer("Background", canvasW, canvasH);
    bg.canvas.getContext("2d")?.drawImage(baseRef.current, 0, 0);
    bg.locked = false;
    const next = [bg, ...layersRef.current];
    baseRef.current = null;
    setHasBase(false);
    syncLayers(next);
    setActiveLayerId(bg.id);
  };

  // Clipboard
  const copy = useCallback(() => {
    const sel = selectionRef.current;
    const layer = getActiveLayer();
    if (floatingRef.current) {
      clipboardRef.current = floatingToClipboard(floatingRef.current);
      setStatusHint("Copied floating selection");
      return;
    }
    if (!sel || !layer) return;
    const extracted = extractSelectionPixels(layer.canvas, sel, false);
    if (extracted) {
      clipboardRef.current = floatingToClipboard(extracted);
      setStatusHint("Copied selection");
    }
  }, []);

  const cut = useCallback(() => {
    const sel = selectionRef.current;
    const layer = getActiveLayer();
    if (floatingRef.current) {
      pushHistory();
      clipboardRef.current = floatingToClipboard(floatingRef.current);
      setFloating(null);
      floatingRef.current = null;
      setSelection(null);
      selectionRef.current = null;
      redraw();
      setStatusHint("Cut floating selection");
      return;
    }
    if (!sel || !layer || layer.locked) {
      setStatusHint("Nothing to cut");
      return;
    }
    pushHistory();
    const extracted = extractSelectionPixels(layer.canvas, sel, true);
    if (extracted) {
      clipboardRef.current = floatingToClipboard(extracted);
      setSelection(null);
      selectionRef.current = null;
      redraw();
      setStatusHint("Cut selection");
    }
  }, [pushHistory, redraw]);

  const paste = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip) {
      setStatusHint("Clipboard empty");
      return;
    }
    pushHistory();
    commitFloatingIfAny();
    const f: FloatingPixels = {
      canvas: cloneCanvas(clip.canvas),
      x: Math.round((sizeRef.current.w - clip.canvas.width) / 2),
      y: Math.round((sizeRef.current.h - clip.canvas.height) / 2),
    };
    floatingRef.current = f;
    setFloating(f);
    const nextSel: Selection = { kind: "rect", x: f.x, y: f.y, w: f.canvas.width, h: f.canvas.height };
    selectionRef.current = nextSel;
    setSelection(nextSel);
    setTool("move");
    redraw();
    setStatusHint("Pasted — move then deselect to commit");
  }, [pushHistory, redraw]);

  const selectAll = useCallback(() => {
    if (floatingRef.current) {
      pushHistory();
      commitFloatingIfAny();
    }
    const next: Selection = { kind: "rect", x: 0, y: 0, w: sizeRef.current.w, h: sizeRef.current.h };
    selectionRef.current = next;
    setSelection(next);
    redraw();
  }, [pushHistory, redraw]);

  const deleteSelection = useCallback(() => {
    if (floatingRef.current) {
      pushHistory();
      setFloating(null);
      floatingRef.current = null;
      setSelection(null);
      selectionRef.current = null;
      redraw();
      return;
    }
    const sel = selectionRef.current;
    const layer = getActiveLayer();
    if (!sel || !layer || layer.locked) return;
    pushHistory();
    clearSelectionOnLayer(layer.canvas, sel);
    redraw();
  }, [pushHistory, redraw]);

  const onEscape = useCallback(() => {
    if (lassoDraftRef.current.length) {
      lassoDraftRef.current = [];
      drawingRef.current = false;
      redraw();
      return;
    }
    deselect();
  }, [deselect, redraw]);

  const handlersRef = useRef({
    setTool,
    undo,
    redo,
    copy,
    cut,
    paste,
    selectAll,
    deselect,
    deleteSelection,
    setSize: (fn: (s: number) => number) => setSize((s) => fn(s)),
    setSpaceDown,
    onEscape,
    canEdit: active,
  });
  handlersRef.current = {
    setTool,
    undo,
    redo,
    copy,
    cut,
    paste,
    selectAll,
    deselect,
    deleteSelection,
    setSize: (fn: (s: number) => number) => setSize((s) => fn(s)),
    setSpaceDown,
    onEscape,
    canEdit: active,
  };

  useDrawShortcuts({
    setTool: (t) => handlersRef.current.setTool(t),
    undo: () => handlersRef.current.undo(),
    redo: () => handlersRef.current.redo(),
    copy: () => handlersRef.current.copy(),
    cut: () => handlersRef.current.cut(),
    paste: () => handlersRef.current.paste(),
    selectAll: () => handlersRef.current.selectAll(),
    deselect: () => handlersRef.current.deselect(),
    deleteSelection: () => handlersRef.current.deleteSelection(),
    setSize: (fn) => handlersRef.current.setSize(fn),
    setSpaceDown: (v) => handlersRef.current.setSpaceDown(v),
    onEscape: () => handlersRef.current.onEscape(),
    canEdit: active,
  });

  // Canvas size ops
  const applyCanvasSize = (w: number, h: number, anchor: CanvasAnchor) => {
    pushHistory();
    commitFloatingIfAny();
    const { layers: nl, base } = reanchorDocument(layersRef.current, baseRef.current, w, h, anchor);
    applyDocument(nl, base, w, h, null, null);
    setStatusHint(`Canvas size ${w}×${h}`);
  };

  const applyImageSize = (w: number, h: number) => {
    pushHistory();
    commitFloatingIfAny();
    const { layers: nl, base } = scaleDocument(layersRef.current, baseRef.current, w, h);
    applyDocument(nl, base, w, h, null, null);
    setStatusHint(`Image scaled to ${w}×${h}`);
  };

  const cropToSelection = () => {
    const b = selectionBounds(selectionRef.current);
    if (!b) {
      setStatusHint("Select a region first");
      return;
    }
    pushHistory();
    commitFloatingIfAny();
    const x = Math.max(0, Math.floor(b.x));
    const y = Math.max(0, Math.floor(b.y));
    const w = Math.min(canvasW - x, Math.ceil(b.w));
    const h = Math.min(canvasH - y, Math.ceil(b.h));
    if (w < 1 || h < 1) return;
    const { layers: nl, base } = cropDocument(layersRef.current, baseRef.current, x, y, w, h);
    applyDocument(nl, base, w, h, null, null);
    setStatusHint(`Cropped to ${w}×${h}`);
  };

  const matchBaseSize = () => {
    const n = baseNaturalRef.current;
    if (!n) return;
    const c = clampCanvasSize(n.w, n.h);
    applyImageSize(c.width, c.height);
  };

  const send = (target: SendTarget) => {
    // commit floating before export
    if (floatingRef.current) {
      commitFloatingIfAny();
    }
    const exportCanvas = makeBlankCanvas(sizeRef.current.w, sizeRef.current.h);
    compositeTo(exportCanvas, baseRef.current, layersRef.current, null);
    onSend(exportCanvas.toDataURL("image/png"), target);
  };

  const cursorClass =
    spaceDown && zoom > 1
      ? "cursor-grab active:cursor-grabbing"
      : tool === "picker"
        ? "cursor-copy"
        : tool === "move"
          ? "cursor-move"
          : tool === "select-rect" || tool === "select-lasso"
            ? "cursor-crosshair"
            : "cursor-crosshair";

  const selBounds = selectionBounds(selection);

  return (
    <div className="flex h-full flex-col gap-3 [&>*]:shrink-0" data-testid="draw-canvas">
      <DrawToolbar
        tool={tool}
        setTool={(t) => {
          if (t !== "move" && floatingRef.current) {
            pushHistory();
            commitFloatingIfAny();
            redraw();
          }
          setTool(t);
        }}
        color={color}
        setColor={setColor}
        size={size}
        setSize={setSize}
        opacity={opacity}
        setOpacity={setOpacity}
        smoothing={smoothing}
        setSmoothing={setSmoothing}
        fillTolerance={fillTolerance}
        setFillTolerance={setFillTolerance}
        historyCount={historyCount}
        redoCount={redoCount}
        hasSelection={Boolean(selection)}
        onUndo={undo}
        onRedo={redo}
        onClearLayer={clearLayer}
        onSend={send}
        onCanvasSize={() => setSizeDialog({ open: true, mode: "canvas-size" })}
        onImageSize={() => setSizeDialog({ open: true, mode: "image-size" })}
        onCropToSelection={cropToSelection}
        onPresetSize={(w, h) => applyCanvasSize(w, h, "c")}
        onMatchBase={matchBaseSize}
        hasBase={hasBase}
      />

      <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-muted-foreground px-0.5">
        <span>
          {canvasW}×{canvasH}
        </span>
        <span>·</span>
        <span>{Math.round(zoom * 100)}%</span>
        <span>·</span>
        <span>{tool}</span>
        {selBounds && (
          <>
            <span>·</span>
            <span>
              sel {Math.round(selBounds.w)}×{Math.round(selBounds.h)}
            </span>
          </>
        )}
        {statusHint && (
          <>
            <span>·</span>
            <span className="text-vermillion/90">{statusHint}</span>
          </>
        )}
        <span className="ml-auto text-muted-foreground/80">
          Space+drag pan · scroll zoom · [ ] brush size · Ctrl+Z undo
        </span>
      </div>

      <div className="drawing-grid gap-3">
        <div className="min-h-0 min-w-0 rounded-md border border-border bg-[#0a0a0d] flex items-center justify-center overflow-hidden p-3">
          <canvas
            ref={displayRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onPointerLeave={onUp}
            onWheel={onWheel}
            className={`max-h-full max-w-full shadow-2xl bg-[#1a1820] touch-none ${cursorClass}`}
            style={{
              width: "auto",
              height: "auto",
              aspectRatio: `${canvasW} / ${canvasH}`,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "center center",
            }}
            data-testid="canvas-draw"
          />
        </div>

        <LayersPanel
          layers={layers}
          activeLayerId={activeLayerId}
          zoom={zoom}
          canvasW={canvasW}
          canvasH={canvasH}
          onSelect={setActiveLayerId}
          onAdd={addLayer}
          onDelete={deleteLayer}
          onToggleVisible={(id) => {
            const layer = layersRef.current.find((l) => l.id === id);
            if (layer) updateLayer(id, { visible: !layer.visible });
          }}
          onToggleLock={(id) => {
            const layer = layersRef.current.find((l) => l.id === id);
            if (layer) updateLayer(id, { locked: !layer.locked });
          }}
          onOpacity={(id, opacity) => updateLayer(id, { opacity })}
          onRename={(id, name) => updateLayer(id, { name })}
          onDuplicate={onDuplicate}
          onMergeDown={onMergeDown}
          onReorder={moveLayer}
          onRasterizeBase={rasterizeBase}
          hasBase={hasBase}
        />
      </div>

      <CanvasSizeDialog
        open={sizeDialog.open}
        mode={sizeDialog.mode}
        currentW={canvasW}
        currentH={canvasH}
        onOpenChange={(open) => setSizeDialog((s) => ({ ...s, open }))}
        onApplyCanvasSize={applyCanvasSize}
        onApplyImageSize={applyImageSize}
      />
    </div>
  );
});
