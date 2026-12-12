// Prototype page: the garden as shaded 3D ASCII. Open /proto.html.
// Flags: ?paper (paper sheet instead of black), ?fps (frame cost), ?grow=0.5, ?yaw=40 and ?zoom=2 (hold a pose).

import { GlyphAtlas } from "../render/glyphs";
import { FONT_FAMILY } from "../theme";
import { buildGarden } from "./garden";
import { type Camera, Raster } from "./raster";

/** Glyph cell in CSS pixels, rounded to whole device pixels so glyphs stay crisp. */
const CELL = { w: 6, h: 11 };
const GROW_SECONDS = 6;
const FRAME_MS = 1000 / 30;
const FOV = 30 * (Math.PI / 180);
/** How far the idle camera drifts to each side, in radians. */
const DRIFT = 0.3;

const query = new URLSearchParams(location.search);
const paper = query.has("paper");
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const heldGrow = query.get("grow");
const still = calm || heldGrow !== null;

const canvas = document.querySelector<HTMLCanvasElement>("#view");
const glow = document.querySelector<HTMLCanvasElement>("#glow");
const replay = document.querySelector<HTMLButtonElement>("#replay");
const readout = document.querySelector<HTMLOutputElement>("#fps");
const ctx = canvas?.getContext("2d");
const glowCtx = glow?.getContext("2d");
if (!canvas || !glow || !replay || !readout || !ctx || !glowCtx) throw new Error("The prototype page is missing an element");

const cloud = buildGarden();
const raster = new Raster(cloud, paper);
// Stand far enough back that the whole tree, plus a margin, fits the height.
const HOME = (cloud.height + 4.5) / (2 * Math.tan(FOV / 2));
const NEAR = HOME * 0.58;
const cam: Camera = { yaw: 0, pitch: 0.16, dist: HOME, target: [0, 0, 0] };

/** Sets the camera distance. Coming closer lowers the gaze from mid-tree to the flowers at the foot. */
function zoomTo(dist: number): void {
  cam.dist = Math.min(HOME * 1.4, Math.max(NEAR, dist));
  cam.target[1] = 2.4 + (cloud.height * 0.36 - 2.4) * Math.min(1, (cam.dist - NEAR) / (HOME - NEAR));
}
zoomTo(HOME / Number(query.get("zoom") ?? 1));
let yaw = Number(query.get("yaw") ?? 0) * (Math.PI / 180);
let atlas: GlyphAtlas | undefined;
let focal = 1;
let origin = { x: 0, y: 0 };
let growStart = performance.now();
let dirty = true;
let dragging = false;

function resize(width: number, height: number): void {
  if (!canvas || !glow || width < 1 || height < 1) return;
  canvas.width = width;
  canvas.height = height;
  // The glow is a quarter-size copy that CSS blurs back up to full size.
  glow.width = width >> 2;
  glow.height = height >> 2;
  const dpr = window.devicePixelRatio || 1;
  atlas = new GlyphAtlas(Math.max(1, Math.round(CELL.w * dpr)), Math.max(1, Math.round(CELL.h * dpr)), FONT_FAMILY);
  raster.resize(width, height, atlas);
  origin = { x: (width - raster.cols * atlas.cw) >> 1, y: (height - raster.rows * atlas.ch) >> 1 };
  // Fit the tree to the height, or to the width when the window is narrow.
  focal = Math.min(height, width * 0.65) / (2 * Math.tan(FOV / 2));
  dirty = true;
}

let last = 0;
let frames = 0;
let workSum = 0;
let projectSum = 0;
let gapSum = 0;

function frame(now: number): void {
  requestAnimationFrame(frame);
  const gap = now - last;
  if (gap < FRAME_MS - 2 || !atlas || !ctx || !glowCtx || !canvas || !glow) return;
  last = now;
  if (still && !dirty) return;
  dirty = false;

  const grow = heldGrow !== null ? Number(heldGrow) : calm ? 1 : Math.min(1, (now - growStart) / (GROW_SECONDS * 1000));
  cam.yaw = yaw + (still ? 0 : DRIFT * Math.sin(now * 0.00013));
  const began = performance.now();
  raster.render(cam, grow, still ? null : now / 1000, focal);
  const projected = performance.now();
  raster.paint(ctx, origin.x, origin.y);
  if (!paper) {
    glowCtx.clearRect(0, 0, glow.width, glow.height);
    glowCtx.drawImage(canvas, 0, 0, glow.width, glow.height);
  }
  if (!readout || readout.hidden) return;
  workSum += performance.now() - began;
  projectSum += projected - began;
  gapSum += gap;
  if (++frames === 30) {
    readout.textContent = `${(workSum / 30).toFixed(1)} ms work (${(projectSum / 30).toFixed(1)} project), ${(gapSum / 30).toFixed(1)} ms per frame, ${raster.alive} of ${cloud.count} points, ${raster.filled} cells`;
    frames = workSum = projectSum = gapSum = 0;
  }
}

canvas.addEventListener("pointerdown", (e) => {
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  yaw -= e.movementX * 0.008;
  cam.pitch = Math.min(1.2, Math.max(-0.05, cam.pitch + e.movementY * 0.005));
  dirty = true;
});
const release = (): void => {
  dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    zoomTo(cam.dist * Math.exp(e.deltaY * 0.001));
    dirty = true;
  },
  { passive: false },
);

// Replaying is motion, so the control only shows when motion is allowed.
replay.hidden = still;
replay.addEventListener("click", () => {
  growStart = performance.now();
});
readout.hidden = !query.has("fps");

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
  growStart = performance.now();
  requestAnimationFrame(frame);
}

// Measure glyphs only once the bundled font is ready, or the atlas would hold a fallback face.
document.fonts.load(`16px "${FONT_FAMILY}"`).then(start, start);
