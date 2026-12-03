// Unified desktop drag & resize for Sinopia's DeckPanel and VideoPanel, matching SiteChat's interactive
// geometry (site-drag.ts): floating windows drag freely by their header, resize from the bottom-right corner, and snap
// back to docked when dropped near the left edge; docked panels resize smoothly from their right border and pull out
// into a floating window when dragged by the header.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { DECK_PANEL, type TDeckPanelMode } from '@/next/features/designly/deck/types';
import {
  CHAT_W,
  FLOAT_MIN,
  floatDropAt,
  floatGrown,
  floatMoved,
  type IFloat,
} from '@/next/features/designly/site-drag';

const STORE_KEY = 'hx-deck-panel-geom';
export const DOCK_W = { default: 340, min: 260, max: CHAT_W.max } as const;
const FLOAT_DEFAULT_W = 360;
const DOCK_SNAP_EDGE = 56;
const UNDOCK_DIST = 28;
const DOCK_GAP = 10;

export interface IPanelGeom {
  dockW: number;
  float: IFloat | null;
}

const clamp = (low: number, high: number, v: number) => Math.max(low, Math.min(high, v));

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const readPanelGeom = (): IPanelGeom => {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { dockW: DOCK_W.default, float: null };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { dockW: DOCK_W.default, float: null };
    const rec = parsed as Record<string, unknown>;
    const dockW = isNum(rec.dockW) ? clamp(DOCK_W.min, DOCK_W.max, Math.round(rec.dockW)) : DOCK_W.default;
    const f = rec.float;
    let float: IFloat | null = null;
    if (
      typeof f === 'object' &&
      f !== null &&
      isNum((f as Record<string, unknown>).x) &&
      isNum((f as Record<string, unknown>).y) &&
      isNum((f as Record<string, unknown>).w) &&
      isNum((f as Record<string, unknown>).h)
    ) {
      const fr = f as Record<string, number>;
      float = {
        x: Math.round(fr.x),
        y: Math.round(fr.y),
        w: Math.max(FLOAT_MIN.w, Math.round(fr.w)),
        h: Math.max(FLOAT_MIN.h, Math.round(fr.h)),
      };
    }
    return { dockW, float };
  } catch {
    return { dockW: DOCK_W.default, float: null };
  }
};

export const writePanelGeom = (geom: IPanelGeom): void => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(geom));
  } catch {
    // Storage may be unavailable (private mode, sandbox); keep working in memory.
  }
};

/** Clamps a floating panel rectangle inside its `.hx-deck` host. */
export const fitFloat = (current: IFloat | null, host: { width: number; height: number }): IFloat => {
  const maxW = Math.max(FLOAT_MIN.w, host.width - 24);
  const maxH = Math.max(FLOAT_MIN.h, host.height - 76);
  const w = clamp(FLOAT_MIN.w, maxW, current?.w ?? FLOAT_DEFAULT_W);
  const h = clamp(FLOAT_MIN.h, maxH, current?.h ?? Math.min(560, maxH));
  const x = clamp(8, Math.max(8, host.width - w - 8), current?.x ?? 24);
  const y = clamp(56, Math.max(56, host.height - h - 16), current?.y ?? host.height - h - 24);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
};

/** Resizes docked width by horizontal delta `dx`, clamped within desktop panel bounds. */
export const dockWidthAt = (startW: number, dx: number): number =>
  Math.round(clamp(DOCK_W.min, DOCK_W.max, startW + dx));

const applyFloatVars = (panel: HTMLElement, f: IFloat): void => {
  panel.style.setProperty('--fx', `${f.x}px`);
  panel.style.setProperty('--fy', `${f.y}px`);
  panel.style.setProperty('--fb', 'auto');
  panel.style.setProperty('--fw', `${f.w}px`);
  panel.style.setProperty('--fh', `${f.h}px`);
};

const clearFloatVars = (panel: HTMLElement): void => {
  panel.style.removeProperty('--fx');
  panel.style.removeProperty('--fy');
  panel.style.removeProperty('--fb');
  panel.style.removeProperty('--fw');
  panel.style.removeProperty('--fh');
};

const applyDockVars = (host: HTMLElement | null, panel: HTMLElement, width: number): void => {
  panel.style.setProperty('--panel-w', `${width}px`);
  host?.style.setProperty('--pw', `${width + DOCK_GAP}px`);
};

const clearDockVars = (host: HTMLElement | null, panel: HTMLElement): void => {
  panel.style.removeProperty('--panel-w');
  host?.style.removeProperty('--pw');
};

export interface IPanelDrag {
  /** Active drag/resize gesture (disables transitions and iframe pointer-events). */
  dragging: boolean;
  /** Pointer handlers for the panel header (`.hx-deck-ph`). */
  head: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  };
  /** Pointer handlers for the docked right-edge resize split (`.hx-deck-psplit`). */
  split: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
    onDoubleClick: () => void;
  };
  /** Pointer handlers for the floating bottom-right corner resize handle (`.hx-deck-pres`). */
  corner: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  };
}

type TActiveGesture =
  | { kind: 'float'; start: IFloat; host: DOMRect; from: { x: number; y: number }; cur: IFloat }
  | { kind: 'undock'; host: DOMRect; from: { x: number; y: number }; popped: IFloat | null }
  | { kind: 'split'; startW: number; fromX: number; curW: number }
  | { kind: 'corner'; start: IFloat; host: DOMRect; from: { x: number; y: number }; cur: IFloat };

const interactiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('button, a, input, textarea, select, [role="tab"]') !== null;

export const usePanelDrag = ({
  panel,
  mode,
  phone,
  onMode,
}: {
  panel: HTMLElement | null;
  mode: TDeckPanelMode;
  phone: boolean;
  onMode: (next: TDeckPanelMode) => void;
}): IPanelDrag => {
  const [geom, setGeom] = useState<IPanelGeom>(readPanelGeom);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<TActiveGesture | null>(null);
  const geomRef = useRef(geom);
  useLayoutEffect(() => {
    geomRef.current = geom;
  });

  // Sync CSS variables with current mode + persisted geometry, and re-clamp float on resize.
  useLayoutEffect(() => {
    if (!panel) return;
    const host = panel.closest<HTMLElement>('.hx-deck');
    if (phone || mode === DECK_PANEL.off) {
      clearFloatVars(panel);
      clearDockVars(host, panel);
      return;
    }
    if (mode === DECK_PANEL.dock) {
      clearFloatVars(panel);
      applyDockVars(host, panel, geom.dockW);
      return () => {
        host?.style.removeProperty('--pw');
      };
    }
    clearDockVars(host, panel);
    const apply = () => {
      const box = host?.getBoundingClientRect();
      if (!box || box.width === 0 || box.height === 0) return;
      applyFloatVars(panel, fitFloat(geomRef.current.float, box));
    };
    apply();
    if (!host || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(apply);
    obs.observe(host);
    return () => obs.disconnect();
  }, [panel, mode, phone, geom.dockW, geom.float]);

  // Clear host data-pdrag if unmounted mid-gesture.
  useEffect(() => {
    if (!panel) return;
    const host = panel.closest<HTMLElement>('.hx-deck');
    if (dragging) host?.setAttribute('data-pdrag', '1');
    else host?.removeAttribute('data-pdrag');
    return () => host?.removeAttribute('data-pdrag');
  }, [panel, dragging]);

  const commit = (next: IPanelGeom) => {
    setGeom(next);
    writePanelGeom(next);
  };

  const endGesture = () => {
    gesture.current = null;
    setDragging(false);
  };

  // ---- Header drag (move float, snap float to dock, or pull docked panel out to float) ----
  const onHeadDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (phone || event.button !== 0 || !panel || interactiveTarget(event.target)) return;
    const host = panel.closest<HTMLElement>('.hx-deck');
    if (!host) return;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (mode === DECK_PANEL.float) {
      const start = fitFloat(geomRef.current.float, rect);
      gesture.current = {
        kind: 'float',
        start,
        host: rect,
        from: { x: event.clientX, y: event.clientY },
        cur: start,
      };
      setDragging(true);
    } else if (mode === DECK_PANEL.dock) {
      gesture.current = {
        kind: 'undock',
        host: rect,
        from: { x: event.clientX, y: event.clientY },
        popped: null,
      };
      setDragging(true);
    }
  };

  const onHeadMove = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || !panel) return;
    if (g.kind === 'float') {
      const next = floatMoved(g.start, g.host, event.clientX - g.from.x, event.clientY - g.from.y);
      g.cur = next;
      applyFloatVars(panel, next);
    } else if (g.kind === 'undock') {
      const dx = event.clientX - g.from.x;
      const dy = event.clientY - g.from.y;
      if (!g.popped && Math.hypot(dx, dy) >= UNDOCK_DIST) {
        const dropped = floatDropAt(g.host, { x: event.clientX, y: event.clientY });
        g.popped = dropped;
        applyFloatVars(panel, dropped);
        commit({ ...geomRef.current, float: dropped });
        onMode(DECK_PANEL.float);
      } else if (g.popped) {
        const next = floatDropAt(g.host, { x: event.clientX, y: event.clientY });
        g.popped = next;
        applyFloatVars(panel, next);
      }
    }
  };

  const onHeadUp = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g) return;
    endGesture();
    if (g.kind === 'float') {
      const px = event.clientX - g.host.left;
      const moved = Math.hypot(event.clientX - g.from.x, event.clientY - g.from.y);
      if (moved >= 16 && px < DOCK_SNAP_EDGE) {
        commit({ ...geomRef.current, float: g.cur });
        onMode(DECK_PANEL.dock);
      } else if (moved > 2) {
        commit({ ...geomRef.current, float: g.cur });
      }
    } else if (g.kind === 'undock' && g.popped) {
      commit({ ...geomRef.current, float: g.popped });
    }
  };

  // ---- Docked right-edge resize split ----
  const onSplitDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (phone || event.button !== 0 || mode !== DECK_PANEL.dock || !panel) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    gesture.current = {
      kind: 'split',
      startW: geomRef.current.dockW,
      fromX: event.clientX,
      curW: geomRef.current.dockW,
    };
    setDragging(true);
  };

  const onSplitMove = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.kind !== 'split' || !panel) return;
    const nextW = dockWidthAt(g.startW, event.clientX - g.fromX);
    g.curW = nextW;
    applyDockVars(panel.closest<HTMLElement>('.hx-deck'), panel, nextW);
  };

  const onSplitUp = () => {
    const g = gesture.current;
    if (!g || g.kind !== 'split') return;
    endGesture();
    commit({ ...geomRef.current, dockW: g.curW });
  };

  const onSplitDoubleClick = () => {
    if (phone || mode !== DECK_PANEL.dock) return;
    commit({ ...geomRef.current, dockW: DOCK_W.default });
  };

  // ---- Floating corner resize ----
  const onCornerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (phone || event.button !== 0 || mode !== DECK_PANEL.float || !panel) return;
    const host = panel.closest<HTMLElement>('.hx-deck');
    if (!host) return;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const start = fitFloat(geomRef.current.float, rect);
    gesture.current = {
      kind: 'corner',
      start,
      host: rect,
      from: { x: event.clientX, y: event.clientY },
      cur: start,
    };
    setDragging(true);
  };

  const onCornerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.kind !== 'corner' || !panel) return;
    const next = floatGrown(g.start, g.host, event.clientX - g.from.x, event.clientY - g.from.y);
    g.cur = next;
    applyFloatVars(panel, next);
  };

  const onCornerUp = () => {
    const g = gesture.current;
    if (!g || g.kind !== 'corner') return;
    endGesture();
    commit({ ...geomRef.current, float: g.cur });
  };

  return {
    dragging,
    head: {
      onPointerDown: onHeadDown,
      onPointerMove: onHeadMove,
      onPointerUp: onHeadUp,
      onPointerCancel: endGesture,
    },
    split: {
      onPointerDown: onSplitDown,
      onPointerMove: onSplitMove,
      onPointerUp: onSplitUp,
      onPointerCancel: endGesture,
      onDoubleClick: onSplitDoubleClick,
    },
    corner: {
      onPointerDown: onCornerDown,
      onPointerMove: onCornerMove,
      onPointerUp: onCornerUp,
      onPointerCancel: endGesture,
    },
  };
};
