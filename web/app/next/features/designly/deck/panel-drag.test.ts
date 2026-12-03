// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import {
  DOCK_W,
  dockWidthAt,
  fitFloat,
  readPanelGeom,
  writePanelGeom,
} from '@/next/features/designly/deck/panel-drag';
import { FLOAT_MIN } from '@/next/features/designly/site-drag';

describe('deck & video panel drag/resize geometry', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clamps docked width within desktop bounds', () => {
    expect(dockWidthAt(340, 100)).toBe(440);
    expect(dockWidthAt(340, -500)).toBe(DOCK_W.min);
    expect(dockWidthAt(340, 500)).toBe(DOCK_W.max);
  });

  it('fits floating geometry cleanly inside host dimensions', () => {
    const fitted = fitFloat(null, { width: 1200, height: 800 });
    expect(fitted.w).toBeGreaterThanOrEqual(FLOAT_MIN.w);
    expect(fitted.h).toBeGreaterThanOrEqual(FLOAT_MIN.h);
    expect(fitted.x).toBeGreaterThanOrEqual(8);
    expect(fitted.y).toBeGreaterThanOrEqual(56);

    const clamped = fitFloat({ x: 5000, y: 5000, w: 900, h: 900 }, { width: 900, height: 600 });
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(900);
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(600);
  });

  it('persists and restores panel geometry from localStorage', () => {
    writePanelGeom({ dockW: 420, float: { x: 120, y: 80, w: 400, h: 460 } });
    expect(readPanelGeom()).toEqual({ dockW: 420, float: { x: 120, y: 80, w: 400, h: 460 } });
  });
});
