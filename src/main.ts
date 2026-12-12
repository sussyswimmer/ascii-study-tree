// Entry point: a full-window canvas showing the garden on a glyph grid.

import { GlyphAtlas } from "./render/glyphs";
import { Grid } from "./render/grid";
import { drawScene, rng } from "./render/scene";
import { CELL, FONT_FAMILY, PAPER } from "./theme";

const canvas = document.querySelector<HTMLCanvasElement>("#garden");
const ctx = canvas?.getContext("2d");
if (!canvas || !ctx) throw new Error("The garden canvas is missing");

interface View {
  grid: Grid;
  atlas: GlyphAtlas;
  /** Offset in device pixels that centres the grid in the window. */
  ox: number;
  oy: number;
  paper?: HTMLCanvasElement;
  night?: boolean;
}
let view: View | undefined;

// Dev aid: ?hour=22 previews another time of day.
const forcedHour = new URLSearchParams(location.search).get("hour");
function now(): Date {
  const date = new Date();
  if (forcedHour !== null) date.setHours(Number(forcedHour), 0);
  return date;
}

/** The sheet itself: paper colour, a wash of sky tint at the top, a few fibres. */
function makePaper(width: number, height: number, night: boolean): HTMLCanvasElement {
  const sheet = document.createElement("canvas");
  sheet.width = width;
  sheet.height = height;
  const p = sheet.getContext("2d");
  if (!p) throw new Error("2D canvas is not available");
  p.fillStyle = night ? PAPER.night : PAPER.day;
  p.fillRect(0, 0, width, height);

  const glow = night ? PAPER.glowNight : PAPER.glowDay;
  const wash = p.createLinearGradient(0, 0, 0, height * 0.6);
  wash.addColorStop(0, `${glow}66`);
  wash.addColorStop(1, `${glow}00`);
  p.fillStyle = wash;
  p.fillRect(0, 0, width, height * 0.6);

  const rand = rng(1);
  const scale = window.devicePixelRatio || 1;
  for (let i = 0; i < (width * height) / (1400 * scale * scale); i++) {
    p.fillStyle = rand() < 0.5 ? "#5a4a2e12" : "#ffffff40";
    p.fillRect(rand() * width, rand() * height, (2 + rand() * 5) * scale, scale);
  }
  return sheet;
}

function resize(width: number, height: number): void {
  if (!canvas || width < 1 || height < 1) return;
  canvas.width = width;
  canvas.height = height;
  const dpr = window.devicePixelRatio || 1;
  // Whole device pixels per cell keep the glyphs crisp at any scale factor.
  const cw = Math.max(1, Math.round(CELL.w * dpr));
  const ch = Math.max(1, Math.round(CELL.h * dpr));
  const grid = new Grid(Math.floor(width / cw), Math.floor(height / ch));
  view = {
    grid,
    atlas: new GlyphAtlas(cw, ch, FONT_FAMILY),
    ox: (width - grid.cols * cw) >> 1,
    oy: (height - grid.rows * ch) >> 1,
  };
  frame();
}

/** Rebuilds the scene and repaints only the cells that changed. */
function frame(): void {
  if (!canvas || !ctx || !view) return;
  const { grid, atlas, ox, oy } = view;
  const { night } = drawScene(grid, now());
  if (!view.paper || night !== view.night) {
    view.night = night;
    view.paper = makePaper(canvas.width, canvas.height, night);
    ctx.drawImage(view.paper, 0, 0);
    grid.invalidate();
  }
  for (const i of grid.composite()) {
    const x = ox + (i % grid.cols) * atlas.cw;
    const y = oy + Math.floor(i / grid.cols) * atlas.ch;
    ctx.drawImage(view.paper, x, y, atlas.cw, atlas.ch, x, y, atlas.cw, atlas.ch);
    const cell = grid.front[i];
    if (!cell) continue;
    if (cell.bg) {
      ctx.fillStyle = cell.bg;
      ctx.fillRect(x, y, atlas.cw, atlas.ch);
    }
    if (cell.ch !== " ") atlas.draw(ctx, cell.ch, cell.fg, x, y);
  }
}

function start(): void {
  if (!canvas) return;
  const observer = new ResizeObserver(([entry]) => {
    const exact = entry.devicePixelContentBoxSize?.[0];
    const dpr = window.devicePixelRatio || 1;
    resize(
      exact ? exact.inlineSize : Math.round(entry.contentRect.width * dpr),
      exact ? exact.blockSize : Math.round(entry.contentRect.height * dpr),
    );
  });
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas); // WebKit has no device-pixel box; contentRect * DPR is close enough
  }
  // The header clock and the sky follow the real time.
  setInterval(() => !document.hidden && frame(), 15_000);
  document.addEventListener("visibilitychange", () => !document.hidden && frame());
}

// Draw only once the bundled font is ready, or the first frame would measure a fallback face.
document.fonts.load(`16px "${FONT_FAMILY}"`).then(start, start);
