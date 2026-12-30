import assert from "node:assert/strict";
import { test } from "node:test";
import { panelLayout } from "../client/src/components/studio-panels";

const expanded = { left: false, right: false };

test("menus become drawers as the window loses room for docked panels", () => {
  for (const [width, left, right] of [
    [320, false, false],
    [983, false, false],
    [984, true, false],
    [1247, true, false],
    [1248, true, true],
    [1920, true, true],
  ] as const) {
    const layout = panelLayout(width, {}, expanded);
    assert.equal(layout.left.docked, left, `Controls at ${width}px`);
    assert.equal(layout.right.docked, right, `Comic at ${width}px`);
  }
});

test("large custom widths leave the editors room after a window resize", () => {
  const requested = { left: 560, right: 500 };
  for (const width of [1920, 1440, 1280, 1248, 1024, 984, 768, 320, 1920]) {
    const { left, right } = panelLayout(width, requested, expanded);
    const occupied = (left.docked ? left.width : 0) + (right.docked ? right.width : 0);
    assert.ok(width - occupied >= Math.min(680, width), `editor at ${width}px`);
    if (left.docked) assert.ok(left.width >= 304 && left.width <= left.max);
    if (right.docked) assert.ok(right.width >= 264 && right.width <= right.max);
    if (width === 1920) assert.deepEqual([left.width, right.width], [560, 500]);
  }
});

test("hiding either docked menu releases space for the other one", () => {
  const requested = { left: 560, right: 560 };
  const leftOnly = panelLayout(1280, requested, { left: false, right: true });
  const rightOnly = panelLayout(1280, requested, { left: true, right: false });
  assert.equal(leftOnly.left.width, 560);
  assert.equal(rightOnly.right.width, 560);
});
