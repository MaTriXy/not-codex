import type { Rectangle } from "electron";

export const MIN_WINDOW_WIDTH = 840;
export const MIN_WINDOW_HEIGHT = 620;
const FALLBACK_WINDOW_SIZE = { width: 1100, height: 780 } as const;
// Headless and still-starting sessions can report an empty or 1x1 display.
const MIN_USABLE_DISPLAY_SIZE = 320;

const FIRST_RUN_WIDTH_RATIO = 0.88;
const FIRST_RUN_HEIGHT_RATIO = 0.9;
// Keep the first window readable on ultrawide and 4K displays.
const FIRST_RUN_MAX_WIDTH = 1680;
const FIRST_RUN_MAX_HEIGHT = 1100;
// A window saved at least this visible is restored untouched. The slack covers
// the invisible resize borders that Windows includes in window bounds.
const MIN_VISIBLE_RATIO = 0.9;
// The strip at the top is the only place to drag the window from, so it needs
// its own check: a window can be 90% visible with the whole strip off-screen.
const DRAG_STRIP_HEIGHT = 40;
const MIN_VISIBLE_DRAG_STRIP_RATIO = 0.5;

export interface SavedWindowState {
  readonly width: number;
  readonly height: number;
  /** Absent when the windowing system hides the position, as Wayland does. */
  readonly position?: { readonly x: number; readonly y: number } | undefined;
  readonly maximized: boolean;
}

export interface WindowPlacement {
  readonly width: number;
  readonly height: number;
  /** Absent means that the window manager, or Electron, picks the position. */
  readonly position?: { readonly x: number; readonly y: number };
  readonly maximized: boolean;
}

function clamp(value: number, minimum: number, maximum: number): number {
  // A display smaller than the minimum wins: the window must fit on it.
  return Math.round(Math.min(maximum, Math.max(minimum, value)));
}

function isUsableDisplay(area: Rectangle): boolean {
  return area.width >= MIN_USABLE_DISPLAY_SIZE && area.height >= MIN_USABLE_DISPLAY_SIZE;
}

function overlapArea(a: Rectangle, b: Rectangle): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function fitSize(
  size: { readonly width: number; readonly height: number },
  bounds: { readonly width: number; readonly height: number },
) {
  return {
    width: clamp(size.width, MIN_WINDOW_WIDTH, bounds.width),
    height: clamp(size.height, MIN_WINDOW_HEIGHT, bounds.height),
  };
}

export function resolveWindowPlacement(input: {
  /** Null when the displays could not be read. */
  readonly primary: Rectangle | null;
  readonly workAreas: readonly Rectangle[];
  readonly saved: SavedWindowState | null;
  readonly canPosition: boolean;
}): WindowPlacement {
  const { saved } = input;
  const workAreas = input.workAreas.filter(isUsableDisplay);
  const primary =
    input.primary && isUsableDisplay(input.primary) ? input.primary : (workAreas[0] ?? null);
  if (primary === null) {
    return {
      width: Math.max(MIN_WINDOW_WIDTH, Math.round(saved?.width ?? FALLBACK_WINDOW_SIZE.width)),
      height: Math.max(MIN_WINDOW_HEIGHT, Math.round(saved?.height ?? FALLBACK_WINDOW_SIZE.height)),
      maximized: saved?.maximized ?? false,
    };
  }
  if (saved === null) {
    return {
      ...fitSize(
        {
          width: Math.min(primary.width * FIRST_RUN_WIDTH_RATIO, FIRST_RUN_MAX_WIDTH),
          height: Math.min(primary.height * FIRST_RUN_HEIGHT_RATIO, FIRST_RUN_MAX_HEIGHT),
        },
        primary,
      ),
      maximized: false,
    };
  }

  const { maximized } = saved;
  if (!input.canPosition) {
    // The compositor chooses the display, so only reject what fits on none.
    const largest = {
      width: Math.max(primary.width, ...workAreas.map((area) => area.width)),
      height: Math.max(primary.height, ...workAreas.map((area) => area.height)),
    };
    return { ...fitSize(saved, largest), maximized };
  }
  if (!saved.position) return { ...fitSize(saved, primary), maximized };

  const bounds = { ...saved.position, width: saved.width, height: saved.height };
  let display: Rectangle | null = null;
  let displayOverlap = 0;
  let visibleArea = 0;
  const dragStrip = { ...bounds, height: DRAG_STRIP_HEIGHT };
  let visibleDragStripArea = 0;
  for (const area of workAreas) {
    const overlap = overlapArea(bounds, area);
    visibleArea += overlap;
    visibleDragStripArea += overlapArea(dragStrip, area);
    if (overlap > displayOverlap) {
      display = area;
      displayOverlap = overlap;
    }
  }
  // The display is gone. Keep the size, and center on the primary display.
  if (display === null) return { ...fitSize(saved, primary), maximized };

  if (
    bounds.width >= MIN_WINDOW_WIDTH &&
    bounds.height >= MIN_WINDOW_HEIGHT &&
    visibleArea >= bounds.width * bounds.height * MIN_VISIBLE_RATIO &&
    visibleDragStripArea >= bounds.width * DRAG_STRIP_HEIGHT * MIN_VISIBLE_DRAG_STRIP_RATIO
  ) {
    return {
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
      position: { x: Math.round(bounds.x), y: Math.round(bounds.y) },
      maximized,
    };
  }

  const size = fitSize(saved, display);
  return {
    ...size,
    position: {
      x: clamp(bounds.x, display.x, display.x + display.width - size.width),
      y: clamp(bounds.y, display.y, display.y + display.height - size.height),
    },
    maximized,
  };
}
