// Entry point: the garden as shaded 3D ASCII on black. Dev flags: ?fps (frame cost), ?grow=0.5, ?yaw=40, ?zoom=2, ?hour=22, ?points=600 (growth to show), ?seed=7 (which garden), ?cell=3 (glyph width in CSS px), ?glow=1 (share of the glow layer), ?run=118 (focused minutes in the stretch under way at opening; it then ticks up in real time and brings the lucky visitors. Without it none of that shows).

import { GROUND, groundUnder, Rig, viewOf } from "./render/camera";
import { buildMesh, type Mesh, type Thing, VISITOR_SPOT } from "./render/garden";
import { type Backdrop, Raster } from "./render/raster";
import { buildSky, isNight } from "./render/sky";
import { CAP_TILES, CAP_VERTS, Terrain } from "./render/terrain";
import { CELL, FONT_FAMILY, GLOW, SKY } from "./theme";
import { BREAK_MINUTES, nextVisitor, type Visitor, visitorAt } from "./world/visitors";
import { newSeed, SPACING, worldReach } from "./world/world";

/** The island and what stands on it, in the order it is built. The grown world's plots are added around it each frame. */
const GARDEN: Thing[] = [{ kind: "island" }, { kind: "tree" }, { kind: "flowers" }, { kind: "specks" }];
const GROW_SECONDS = 7;
const FRAME_MS = 1000 / 30;
const SKY_REFRESH_MS = 15_000;
/** Frames the cost readout averages over: three seconds at full rate. */
const WINDOW = 90;
/** A press is a click when the pointer stays within this many CSS pixels and lifts within this many ms. Anything else is a drag or a hold. */
const CLICK_PX = 5;
const CLICK_MS = 400;
const RIPPLE_MS = 600;
/** A lucky visitor springs up over this long, and the news of it stays this long. */
const ARRIVE_MS = 1500;
const NEWS_MS = 8000;
/** Cells in the stretch's progress bar: as wide as the line above it. */
const BAR = 30;
/** Share of the camera's distance one arrow key press moves the view. */
const KEY_STEP = 0.12;
// shortcut: one stored key each, replaced by the settings table and tree.seed in P2.
const MOTION_KEY = "tilth.motion";
const SEED_KEY = "tilth.seed";

// Storage can throw (blocked, full, private mode), and neither key is worth a crash.
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The wish is lost on reload, nothing more.
  }
}

const query = new URLSearchParams(location.search);
/** A number given in the address, or the fallback when it is missing or not a number. */
function flag<T>(name: string, fallback: T): number | T {
  const raw = query.get(name);
  return raw !== null && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
}
const heldGrow = flag("grow", null);
const heldHour = flag("hour", null);
const points = Math.max(0, flag("points", 0));
// shortcut: stands in for the session tracker (P2, P5). Focused minutes in the stretch under way when the page opened, or null for no stretch at all.
const runAtOpen = flag("run", null);
/** Glyph cell in CSS pixels. The height keeps the theme's 1 to 2 shape. */
const cellWidth = Math.min(12, Math.max(2, flag("cell", CELL.w)));
const cellCss = { w: cellWidth, h: (cellWidth * CELL.h) / CELL.w };
/** Share of the glow layer drawn, 0 to 1. Less glow shows each glyph more plainly. */
const glowShare = Math.min(1, Math.max(0, flag("glow", GLOW)));

/** The garden's seed: the one in the address, or one drawn the first time and kept. */
function gardenSeed(): number {
  const given = flag("seed", null);
  if (given !== null) return given >>> 0;
  const kept = stored(SEED_KEY);
  // Digits only: Number("") is 0, which would pass for a seed.
  if (kept !== null && /^\d+$/.test(kept) && Number(kept) <= 4294967295) return Number(kept);
  const drawn = newSeed();
  store(SEED_KEY, String(drawn));
  return drawn;
}

function need<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`The page is missing ${selector}`);
  return found;
}
const canvas = need<HTMLCanvasElement>("#view");
const glow = need<HTMLCanvasElement>("#glow");
const replay = need<HTMLButtonElement>("#replay");
const homeButton = need<HTMLButtonElement>("#home");
const motion = need<HTMLButtonElement>("#motion");
const note = need<HTMLElement>("#motion-note");
const readout = need<HTMLOutputElement>("#fps");
const runBox = need<HTMLElement>("#run");
const runNow = need<HTMLElement>("#run-now");
const runBar = need<HTMLElement>("#run-bar");
const runHere = need<HTMLElement>("#run-here");
const runNote = need<HTMLElement>("#run-note");
const news = need<HTMLElement>("#news");
function pen(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const made = target.getContext("2d");
  if (!made) throw new Error("2D canvas is not available");
  return made;
}
const ctx = pen(canvas);
const glowCtx = pen(glow);

const mesh = buildMesh(GARDEN);
const raster = new Raster();
const rig = new Rig(mesh);
rig.heading = flag("yaw", 0) * (Math.PI / 180);
rig.zoomTo(rig.cam.home / flag("zoom", 1));
const seed = gardenSeed();
const terrain = new Terrain(seed, points);
// The land ends at the last finished ring. The ring being filled lies one spacing further out, so travel reaches that far.
rig.limit = (x, z) => worldReach(seed, points, x, z) + SPACING;
/** The meshes of one frame: the island first, then the plots in view. Reused so a frame allocates nothing for it. */
const scene: Mesh[] = [];

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const storedPause = (): boolean => stored(MOTION_KEY) === "paused";
// A held growth value is a still to look at, so it starts paused too.
let paused = calm.matches || heldGrow !== null || storedPause();
let cell: { w: number; h: number } | undefined;
let origin = { x: 0, y: 0 };
/** Device pixels the scene is fitted to. The sky sizes its disc against it. */
let fitted = 1;
let sky: Backdrop | undefined;
let night = false;
let growStart = performance.now();
/** When the page opened, on the same clock. The stretch is counted from here. */
const opened = growStart;
/** Motion shown so far, in ms. It stands still while paused, so nothing jumps on resume. */
let clock = 0;
let dirty = true;
/** The press under way: which pointer, where and when it began, whether it has moved far enough to be a drag, and whether the wheel turned since. */
let press: { id: number; x: number; y: number; at: number; drag: boolean; zoomed: boolean; lastX: number; lastY: number } | undefined;
/** The ring spreading from the last click, and when it began. */
let ripple: { x: number; z: number; at: number } | undefined;
/** The lucky visitor in the garden: who it is, its mesh, and when it began to spring up. */
let visitor: { who: Visitor; mesh: Mesh; since: number } | undefined;
let newsTimer = 0;
let raf = 0;
let last = 0;

let frames = 0;
let workSum = 0;
let workMax = 0;
let projectSum = 0;
/** Of the mesh time, the part spent finding plots and building their meshes. */
let pickSum = 0;
let pickMax = 0;
let gapSum = 0;
let gapMax = 0;

/** Asks for one frame. While paused this is the only thing that makes one happen. */
function schedule(): void {
  if (raf === 0 && !document.hidden) raf = requestAnimationFrame(tick);
}

function redraw(): void {
  dirty = true;
  schedule();
}

function tick(now: number): void {
  raf = 0;
  if (document.hidden || !cell || (paused && !dirty)) return;
  // 30 fps cap: a frame that comes early waits for the next one.
  if (now - last >= FRAME_MS - 2) draw(now, cell);
  if (!paused || dirty) schedule();
}

function draw(now: number, size: { w: number; h: number }): void {
  const gap = now - last;
  last = now;
  dirty = false;
  // A long gap is a pause or a hidden window, not motion to catch up on.
  if (!paused) clock += Math.min(gap, 100);
  // The frame time can trail performance.now() taken at a click by a few ms, so neither may start below 0.
  const grow = heldGrow ?? (paused ? 1 : Math.min(1, Math.max(0, (now - growStart) / (GROW_SECONDS * 1000))));
  rig.aim(clock);
  if (rig.gliding) rig.step(Math.min(gap, 100));
  const age = ripple ? Math.max(0, (now - ripple.at) / RIPPLE_MS) : 1;
  if (age >= 1) ripple = undefined;

  const began = performance.now();
  scene.length = 0;
  scene.push(mesh);
  terrain.pick(rig.cam, viewOf(rig.cam), scene);
  if (visitor) {
    // The visitor keeps its own clock. A still and a pause show it finished, like the rest of the garden.
    visitor.mesh.grow = heldGrow !== null || paused ? 1 : Math.min(1, (now - visitor.since) / ARRIVE_MS);
    if (visitor.mesh.grow > 0) scene.push(visitor.mesh);
  }
  const picked = performance.now();
  raster.render(rig.cam, grow, clock / 1000, scene);
  const projected = performance.now();
  raster.paint(ctx, origin.x, origin.y, sky, ripple && { x: ripple.x, y: GROUND, z: ripple.z, age });
  // Plots that had to wait for their mesh, a glide and a ripple all need another frame, paused or not.
  if (terrain.waiting || rig.gliding || ripple) dirty = true;
  glowCtx.clearRect(0, 0, glow.width, glow.height);
  glowCtx.globalAlpha = glowShare;
  glowCtx.drawImage(canvas, 0, 0, glow.width, glow.height);
  glowCtx.globalAlpha = 1;
  // The tint lands only where the glow already has light, so black stays black.
  glowCtx.globalCompositeOperation = "source-atop";
  glowCtx.fillStyle = night ? SKY.glowNight : SKY.glowDay;
  glowCtx.fillRect(0, 0, glow.width, glow.height);
  glowCtx.globalCompositeOperation = "source-over";

  if (readout.hidden) return;
  const work = performance.now() - began;
  workSum += work;
  workMax = Math.max(workMax, work);
  projectSum += projected - began;
  pickSum += picked - began;
  pickMax = Math.max(pickMax, picked - began);
  gapSum += gap;
  gapMax = Math.max(gapMax, gap);
  if (++frames === WINDOW) {
    const per = gapSum / WINDOW;
    const [full, light, bare] = terrain.shown;
    readout.textContent =
      `${(workSum / WINDOW).toFixed(1)} ms work (worst ${workMax.toFixed(1)}, ${(projectSum / WINDOW).toFixed(1)} mesh, ${(pickSum / WINDOW).toFixed(1)} pick, worst ${pickMax.toFixed(1)}), ` +
      `${per.toFixed(1)} ms per frame (${(1000 / per).toFixed(1)} fps, slowest ${gapMax.toFixed(0)} ms), grow ${grow.toFixed(2)}, ` +
      `${raster.drawn} of ${raster.tris} triangles, ${raster.verts} vertices, ${raster.filled} of ${raster.cols}x${raster.rows} cells, ramp ${raster.glyphs}, ${size.w}x${size.h} px cells, ` +
      `plots ${full} full ${light} light ${bare} bare, cache ${terrain.pieces} meshes ${terrain.verts} of ${CAP_VERTS} vertices, ${terrain.tilesHeld} of ${CAP_TILES} tiles, ` +
      `at ${rig.cam.target[0].toFixed(1)} ${rig.cam.target[2].toFixed(1)}`;
    frames = workSum = workMax = projectSum = pickSum = pickMax = gapSum = gapMax = 0;
  }
}

/** Rebuilds the sky for the hour it is now. */
function refreshSky(): void {
  if (!cell || document.hidden) return;
  const date = new Date();
  const hour = heldHour ?? date.getHours() + date.getMinutes() / 60;
  night = isNight(hour);
  sky = buildSky(hour, raster.cols, raster.rows, cell.w, cell.h, fitted);
  redraw();
}

function resize(width: number, height: number): void {
  if (width < 1 || height < 1) return;
  canvas.width = width;
  canvas.height = height;
  // The glow is a quarter-size copy that CSS blurs back up to full size.
  glow.width = width >> 2;
  glow.height = height >> 2;
  // Device pixels per CSS pixel. The reported ratio is exact, so it wins while the canvas agrees with it; an emulated window can report 1 over a 2x backing store, and then the canvas is believed.
  const reported = window.devicePixelRatio || 1;
  const measured = canvas.clientWidth > 0 ? width / canvas.clientWidth : reported;
  const dpr = Math.abs(measured - reported) <= reported * 0.05 ? reported : measured;
  // Whole device pixels per cell keep the glyphs crisp at any scale factor.
  cell = { w: Math.max(1, Math.round(cellCss.w * dpr)), h: Math.max(1, Math.round(cellCss.h * dpr)) };
  raster.resize(width, height, cell.w, cell.h, FONT_FAMILY);
  origin = { x: (width - raster.cols * cell.w) >> 1, y: (height - raster.rows * cell.h) >> 1 };
  fitted = rig.fit(width, height);
  readout.textContent = `${mesh.tris} triangles, ${mesh.verts} vertices on the island, ${raster.cols}x${raster.rows} cells, ramp ${raster.glyphs}`;
  refreshSky();
}

function showMotion(): void {
  motion.textContent = paused ? "Motion: paused" : "Motion: on";
  motion.disabled = calm.matches;
  note.hidden = !calm.matches;
  // Replaying is motion, so the control only shows when motion is allowed.
  replay.hidden = paused || heldGrow !== null;
}

function setPaused(next: boolean): void {
  paused = next;
  // Either way the finished garden shows: a pause never restarts the intro.
  growStart = -Infinity;
  if (visitor) visitor.since = -Infinity;
  // A pause is a wish for no motion, so a glide ends where it was going and the ring goes.
  rig.settle();
  ripple = undefined;
  showMotion();
  redraw();
}

motion.addEventListener("click", () => {
  store(MOTION_KEY, paused ? "on" : "paused");
  setPaused(!paused);
});
calm.addEventListener("change", () => setPaused(calm.matches || heldGrow !== null || storedPause()));
replay.addEventListener("click", () => {
  growStart = performance.now();
  // The visitor comes back last, as it does when the page opens with it already earned.
  if (visitor) visitor.since = growStart + GROW_SECONDS * 1000;
  schedule();
});

/** Minutes as the garden writes them: 1h58. */
const clockOf = (minutes: number): string => `${Math.floor(minutes / 60)}h${String(Math.floor(minutes % 60)).padStart(2, "0")}`;
const plantsOf = (who: Visitor): string => `${who.plants} ${who.plants === 1 ? "plant" : "plants"}`;
/** Writes a line only when it changed, so a tick that changes nothing touches nothing. */
function write(line: HTMLElement, text: string, colour?: Visitor): void {
  if (line.textContent !== text) line.textContent = text;
  if (colour) line.dataset.visitor = colour.id;
}

/** The stretch in words, top left: how long it is, what comes next and how near that is, and who is here. Plain text outside any live region, so it can tick without being read out. */
function showRun(minutes: number): void {
  const next = nextVisitor(minutes);
  if (next) {
    // The bar runs from the last visitor's mark to the next one's, so each stage starts empty.
    const from = visitorAt(minutes)?.afterMinutes ?? 0;
    const done = Math.floor((BAR * (minutes - from)) / (next.afterMinutes - from));
    write(runNow, `${clockOf(minutes)} / ${clockOf(next.afterMinutes)}  ${next.name} next`);
    write(runBar, "\u2588".repeat(done) + "\u2591".repeat(BAR - done), next);
    write(runNote, `A break of up to ${BREAK_MINUTES} min keeps the stretch.`);
  } else {
    // The last visitor has come: the time, and nothing left to chase.
    write(runNow, `${clockOf(minutes)} in one stretch`);
    write(runBar, "");
    write(runNote, "");
  }
  if (visitor) write(runHere, `${visitor.who.name} is here\nLuck x${visitor.who.luck} on your next ${plantsOf(visitor.who)}`, visitor.who);
}

/**
 * Brings the visitor the stretch has earned, if it is not here yet, and brings the words up to date.
 * A visitor earned while the window was hidden arrives when it shows again, so its moment is seen.
 * `opening` is the one earned before the page opened: it comes at the end of the garden's intro, with no ring and no news.
 */
function watchRun(opening = false): void {
  if (runAtOpen === null || (document.hidden && !opening)) return;
  const now = performance.now();
  // From the clock, not from frames drawn: time spent hidden or paused is still part of the stretch.
  const minutes = Math.max(0, runAtOpen) + (now - opened) / 60_000;
  const earned = visitorAt(minutes);
  if (earned && earned !== visitor?.who) {
    visitor = { who: earned, mesh: buildMesh([{ kind: "visitor", id: earned.id }]), since: opening ? growStart + GROW_SECONDS * 1000 : now };
    if (!opening) {
      if (!paused) ripple = { x: VISITOR_SPOT[0], z: VISITOR_SPOT[1], at: now };
      news.dataset.visitor = earned.id;
      news.textContent = `The ${earned.name.toLowerCase()} has come.\nLuck x${earned.luck} on your next ${plantsOf(earned)}.`;
      clearTimeout(newsTimer);
      newsTimer = setTimeout(() => (news.textContent = ""), NEWS_MS);
    }
    redraw();
  }
  showRun(minutes);
}

/** Sends the view to the ground under a place in the window, given in CSS pixels. Paused motion jumps there with no ring. */
function travelTo(clientX: number, clientY: number): void {
  if (!cell) return;
  const box = canvas.getBoundingClientRect();
  // Device pixels from the top left of the glyph grid.
  const x = ((clientX - box.left) * canvas.width) / box.width - origin.x;
  const y = ((clientY - box.top) * canvas.height) / box.height - origin.y;
  // What is drawn under the pointer is the place meant: a flower's own spot, not the ground far behind it.
  const depth = raster.depthAt(Math.floor(x / cell.w), Math.floor(y / cell.h));
  const spot = groundUnder(rig.cam, viewOf(rig.cam), x - (raster.cols * cell.w) / 2, (raster.rows * cell.h) / 2 - y, depth);
  if (!spot) return;
  rig.travel(spot[0], spot[1], !paused);
  if (!paused) ripple = { x: spot[0], z: spot[1], at: performance.now() };
  redraw();
}

canvas.addEventListener("pointerdown", (e) => {
  // A second finger or another button is not a press, and must not replace the one under way.
  if (!e.isPrimary || e.button !== 0) return;
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, drag: false, zoomed: false, lastX: e.clientX, lastY: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!press || e.pointerId !== press.id) return;
  // The button came up unseen (lost pointerup), or a right-button drag: no turning.
  if ((e.buttons & 1) === 0) {
    press = undefined;
    return;
  }
  // The view holds still until the pointer has left the click's slack, so a click never nudges it.
  if (!press.drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) < CLICK_PX) return;
  press.drag = true;
  // Turn by the whole way since the last turn, so the slack the click allowed is not lost from the start of the drag.
  rig.turn(e.clientX - press.lastX, e.clientY - press.lastY);
  press.lastX = e.clientX;
  press.lastY = e.clientY;
  redraw();
});
canvas.addEventListener("pointerup", (e) => {
  if (!press || e.pointerId !== press.id) return;
  // A zoom since the press makes the last painted depth stale, so the click would land off.
  if (!press.drag && !press.zoomed && e.button === 0 && e.timeStamp - press.at <= CLICK_MS) travelTo(e.clientX, e.clientY);
  press = undefined;
});
canvas.addEventListener("pointercancel", (e) => {
  if (press && e.pointerId === press.id) press = undefined;
});
homeButton.addEventListener("click", () => {
  rig.travel(0, 0, !paused);
  redraw();
});
/** Arrow keys as steps across the screen: right, and ahead into the view. */
const KEYS: Record<string, [right: number, ahead: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const step = KEYS[e.key];
  if (step) rig.pan(step[0] * rig.cam.dist * KEY_STEP, step[1] * rig.cam.dist * KEY_STEP, !paused);
  else if (e.key === "Home") rig.travel(0, 0, !paused);
  else return;
  e.preventDefault();
  redraw();
});
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (press) press.zoomed = true;
    rig.zoomTo(rig.cam.dist * Math.exp(e.deltaY * 0.001));
    redraw();
  },
  { passive: false },
);

/** The latest size the observer reported and the frame that will apply it. A burst of callbacks costs one resize. */
let wanted: { w: number; h: number } | undefined;
let resizeRaf = 0;

function applyResize(now: number): void {
  resizeRaf = 0;
  if (!wanted) return;
  const { w, h } = wanted;
  wanted = undefined;
  resize(w, h);
  // Resizing clears the canvas, so paint at once instead of showing it blank until the 30 fps gate opens.
  if (cell && !document.hidden) draw(now, cell);
}

function start(): void {
  const observer = new ResizeObserver(([entry]) => {
    const exact = entry.devicePixelContentBoxSize?.[0];
    const dpr = window.devicePixelRatio || 1;
    wanted = {
      w: exact ? exact.inlineSize : Math.round(entry.contentRect.width * dpr),
      h: exact ? exact.blockSize : Math.round(entry.contentRect.height * dpr),
    };
    if (resizeRaf === 0) resizeRaf = requestAnimationFrame(applyResize);
  });
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas); // WebKit has no device-pixel box; contentRect * DPR is close enough
  }
  growStart = performance.now();
  // The sky follows the real clock. Nothing is drawn while the window is hidden; coming back catches up.
  if (heldHour === null) setInterval(refreshSky, SKY_REFRESH_MS);
  document.addEventListener("visibilitychange", refreshSky);
  if (runAtOpen === null) return;
  runBox.hidden = false;
  watchRun(true);
  // Once a second is enough for words that change once a minute. It draws nothing unless a visitor comes.
  setInterval(watchRun, 1000);
  document.addEventListener("visibilitychange", () => watchRun());
}

readout.hidden = !query.has("fps");
showMotion();
// Measure glyphs only once the bundled font is ready, or the atlas would hold a fallback face.
document.fonts.load(`16px "${FONT_FAMILY}"`).then(start, start);
