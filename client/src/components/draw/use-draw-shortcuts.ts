import { useEffect, useRef } from "react";
import type { Tool } from "./types";

type Handlers = {
  setTool: (t: Tool) => void;
  undo: () => void;
  redo: () => void;
  copy: () => void;
  cut: () => void;
  paste: () => void;
  selectAll: () => void;
  deselect: () => void;
  deleteSelection: () => void;
  setSize: (fn: (s: number) => number) => void;
  setSpaceDown: (v: boolean) => void;
  onEscape: () => void;
  canEdit: boolean;
};

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

export function useDrawShortcuts(handlers: Handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const h = ref.current;
      if (!h.canEdit) return;
      if (event.code === "Space" && !isTypingTarget(event.target)) {
        event.preventDefault();
        h.setSpaceDown(true);
        return;
      }
      if (isTypingTarget(event.target)) return;

      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "z" && !event.shiftKey) {
        event.preventDefault();
        h.undo();
        return;
      }
      if (mod && (key === "y" || (key === "z" && event.shiftKey))) {
        event.preventDefault();
        h.redo();
        return;
      }
      if (mod && key === "c") {
        event.preventDefault();
        h.copy();
        return;
      }
      if (mod && key === "x") {
        event.preventDefault();
        h.cut();
        return;
      }
      if (mod && key === "v") {
        event.preventDefault();
        h.paste();
        return;
      }
      if (mod && key === "a") {
        event.preventDefault();
        h.selectAll();
        return;
      }
      if (mod && key === "d") {
        event.preventDefault();
        h.deselect();
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        h.onEscape();
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && h.canEdit) {
        event.preventDefault();
        h.deleteSelection();
        return;
      }

      if (event.key === "[") {
        event.preventDefault();
        h.setSize((s) => Math.max(1, s - (event.shiftKey ? 10 : 1)));
        return;
      }
      if (event.key === "]") {
        event.preventDefault();
        h.setSize((s) => Math.min(96, s + (event.shiftKey ? 10 : 1)));
        return;
      }

      if (mod) return;
      switch (key) {
        case "b":
          h.setTool("brush");
          break;
        case "e":
          h.setTool("eraser");
          break;
        case "g":
          h.setTool("fill");
          break;
        case "i":
          h.setTool("picker");
          break;
        case "v":
          h.setTool("move");
          break;
        case "m":
          h.setTool("select-rect");
          break;
        case "l":
          h.setTool("select-lasso");
          break;
        default:
          break;
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        if (ref.current.canEdit && !isTypingTarget(event.target)) event.preventDefault();
        ref.current.setSpaceDown(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);
}
