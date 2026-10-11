import { describe, expect, it } from 'vitest';
import { cameraFrameInPane, clampPovRatio, splitViewPanes, visibleEditorSize } from '../src/scene/splitView';
import { SHOT_ASPECT } from '../src/scene/shotCamera';

describe('POV split view geometry', () => {
  it('fits beside desktop panels and above mobile sheets without changing the canvas size', () => {
    expect(visibleEditorSize(1440, 1000, [
      { x: 1140, y: 0, width: 300, height: 1000 },
      { x: 12, y: 964, width: 1416, height: 36 },
      { x: 0, y: 0, width: 0, height: 0 },
    ])).toEqual({ width: 1140, height: 964 });
    expect(visibleEditorSize(600, 860, [{ x: 0, y: 387, width: 600, height: 473 }])).toEqual({ width: 600, height: 387 });
    expect(visibleEditorSize(1440, 1000, [{ x: 1100, y: 80, width: 298, height: 200 }])).toEqual({ width: 1440, height: 1000 });
  });
  it('keeps resized and entering panes adjacent and their film frames inside each pane', () => {
    for (const [width, height] of [[1440, 900], [1024, 720], [393, 852]]) {
      for (const ratio of [.3, .5, .7, .99]) {
        const panes = splitViewPanes(width, height, ratio);
        expect(panes.pov.width + panes.camera.width).toBe(width);
        expect(panes.camera.x).toBe(panes.pov.width);
        for (const pane of Object.values(panes)) {
          for (const [scale, x, y] of [[1, 0, 0], [.5, 10000, -10000], [.72, -10000, 10000]]) {
            const frame = cameraFrameInPane(pane, scale, x, y);
            expect(frame.width / frame.height).toBeCloseTo(SHOT_ASPECT);
            expect(frame.x).toBeGreaterThanOrEqual(pane.x);
            expect(frame.y).toBeGreaterThanOrEqual(pane.y);
            expect(frame.x + frame.width).toBeLessThanOrEqual(pane.x + pane.width + 1e-8);
            expect(frame.y + frame.height).toBeLessThanOrEqual(pane.y + pane.height + 1e-8);
          }
        }
      }
    }
  });

  it('bounds pointer and keyboard resizing while preserving the chosen ratio', () => {
    expect(clampPovRatio(-1)).toBe(.3);
    expect(clampPovRatio(2)).toBe(.7);
    expect(clampPovRatio(.425)).toBe(.425);
  });
});
