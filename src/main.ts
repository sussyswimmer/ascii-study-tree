// Entry point: the garden as shaded 3D ASCII on black. Dev flags: ?fps (frame cost), ?grow=0.5, ?yaw=40, ?zoom=2, ?hour=22, ?points=600 (growth to show), ?seed=7 (which garden), ?cell=3 (glyph width in CSS px), ?glow=1 (share of the glow layer),
// ?subjects=9 (how many placeholder subjects the tree has), ?leaf=0.1 (leaf density of every bough), ?live=30 (points a second studied in the first subject, to watch the tree grow),
// ?rain (the goal rain, as when the day's goal is hit).

import demo from "../assets/catalog/demo.json";
import { GROUND, groundUnder, Rig, viewOf } from "./render/camera";
import { buildMesh, type Mesh, subjectGlow, type Thing, TreeMeshes } from "./render/garden";
import { type Held, hoursText, labelAt, layout, type Placed, type Want } from "./render/labels";
import { rainAt, showerEnd } from "./render/rain";
import { type Backdrop, type Label, pack, Raster } from "./render/raster";
import { buildSky, isNight } from "./render/sky";
import { CAP_TILES, CAP_VERTS, Terrain } from "./render/terrain";
import { newestGrowth, type SubjectIn, type TreeShape, treeShape } from "./render/tree";
import { CELL, FONT_FAMILY, GLOW, SKY, subjectColor } from "./theme";
import { hash32, newSeed, SPACING, worldReach } from "./world/world";

/** The island and what stands on it, in the order it is built. The study tree is a mesh of its own, and the grown world's plots are added around them each frame. */
const GARDEN: Thing[] = [{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }];
const GROW_SECONDS = 7;
const FRAME_MS = 1000 / 30;
const SKY_REFRESH_MS = 15_000;
/** Frames the cost readout averages over: three seconds at full rate. */
const WINDOW = 90;
/** A press is a click when the pointer stays within this many CSS pixels and lifts within this many ms. Anything else is a drag or a hold. */
const CLICK_PX = 5;
const CLICK_MS = 400;
const RIPPLE_MS = 600;
/** The newest growth glints for this long, starting this much brighter. */
const GLINT_MS = 1600;
const GLINT_LIGHT = 0.9;
/** Wood the tree must gain, in world units, before the gain is shown as a glint: about one glyph cell at the home view. Less would glint every minute for growth nobody can see. */
const GLINT_EVERY = 0.13;
/** With ?live, the tree is rebuilt at most this often. */
const LIVE_MS = 500;
/** Longest subject name a label shows, in letters. */
const NAME_MAX = 14;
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
const givenPoints = flag("points", null);
const points = Math.max(0, givenPoints ?? 0);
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
const branches = need<HTMLUListElement>("#branches");
function pen(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const made = target.getContext("2d");
  if (!made) throw new Error("2D canvas is not available");
  return made;
}
const ctx = pen(canvas);
const glowCtx = pen(glow);

/** A subject as the garden shows it. Until P2 these are placeholders from demo.json. */
interface Subject extends SubjectIn {
  name: string;
  color: string;
  /** Focused minutes, for the label's hours. */
  minutes: number;
}

// shortcut: placeholder subjects, replaced by the store's subjects in P2.
/** The placeholder subjects. ?points shares that many points among them as demo.json does; without it they keep demo.json's own. */
function demoSubjects(): Subject[] {
  const count = Math.max(0, Math.min(48, Math.floor(flag("subjects", demo.subjects.length))));
  const leaf = flag("leaf", null);
  const picked = Array.from({ length: count }, (_, i) => {
    const from = demo.subjects[i % demo.subjects.length];
    const round = Math.floor(i / demo.subjects.length);
    // Past the listed ones, the same subjects come round again with fewer points and a number to tell them apart.
    return { name: round ? `${from.name} ${round + 1}` : from.name, points: from.points / (1 + round), leaf: from.leaf };
  });
  const sum = picked.reduce((total, s) => total + s.points, 0);
  const scale = givenPoints === null || sum === 0 ? 1 : points / sum;
  return picked.map((s, i) => ({
    key: `demo-${i}`,
    name: s.name,
    color: subjectColor(i),
    points: s.points * scale,
    minutes: s.points * scale,
    leaf: leaf === null ? s.leaf : Math.min(1, Math.max(0, leaf)),
  }));
}

const seed = gardenSeed();
const subjects = demoSubjects();
const isle = buildMesh(GARDEN);
let shape = treeShape({ seed, subjects });
/** The shape whose growth was last shown with a glint. Growth is measured against it. */
let glinted: TreeShape = shape;
/** The tree in parts (trunk, one mesh a subject, the tuft), so a minute of study rebuilds only the parts it changed. */
const treeMeshes = new TreeMeshes();
let tree = treeMeshes.build(shape, subjects.map((s) => s.color), seed);
const treeSum = (key: "tris" | "verts"): number => tree.reduce((sum, m) => sum + m[key], 0);
const raster = new Raster();
const bounds = (): { top: number; floor: number } => ({ top: Math.max(isle.top, ...tree.map((m) => m.top)), floor: isle.floor });
const rig = new Rig(bounds());
rig.heading = flag("yaw", 0) * (Math.PI / 180);
rig.zoomTo(rig.cam.home / flag("zoom", 1));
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
/** Motion shown so far, in ms. It stands still while paused, so nothing jumps on resume. */
let clock = 0;
let dirty = true;
/** The press under way: which pointer, where and when it began, whether it has moved far enough to be a drag, and whether the wheel turned since. */
let press: { id: number; x: number; y: number; at: number; drag: boolean; zoomed: boolean; lastX: number; lastY: number } | undefined;
/** The ring spreading from the last click, and when it began. */
let ripple: { x: number; z: number; at: number } | undefined;
/** When the newest growth began to glint, or 0 when nothing glints, and the limbs that glint. */
let glintAt = 0;
let glintLimbs: ReadonlySet<number> | undefined;
/** When the goal rain began, or 0 when none falls, and how many showers there have been, which picks each shower's drops. */
let rainFrom = 0;
let showers = 0;
/** Labels as last placed on the grid, their held places, the one under the pointer and the one a click pinned open. */
let labels: Placed[] = [];
const heldLabels = new Map<number, Held>();
let hotLabel: number | undefined;
let pinnedLabel: number | undefined;
/** Where the pointer last was over the garden, in CSS pixels, while it is there. */
let pointerAt: { x: number; y: number } | undefined;
const drawnLabels: Label[] = [];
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
  const glintAge = glintAt ? Math.max(0, (now - glintAt) / GLINT_MS) : 1;
  if (glintAge >= 1) glintAt = 0;

  const began = performance.now();
  scene.length = 0;
  scene.push(isle, ...tree);
  terrain.pick(rig.cam, viewOf(rig.cam), scene);
  const picked = performance.now();
  raster.render(rig.cam, grow, clock / 1000, scene, glintAt ? GLINT_LIGHT * (1 - glintAge) ** 2 : 0);
  const projected = performance.now();
  placeLabels(grow);
  if (rainFrom && now - rainFrom >= showerEnd(raster.rows)) rainFrom = 0;
  const rain = rainFrom ? rainAt(hash32(seed, showers), raster.cols, raster.rows, Math.max(0, now - rainFrom)) : undefined;
  raster.paint(ctx, origin.x, origin.y, sky, ripple && { x: ripple.x, y: GROUND, z: ripple.z, age }, drawnLabels, rain);
  // Plots that had to wait for their mesh, a glide, a ripple, a glint and rain all need another frame, paused or not.
  if (terrain.waiting || rig.gliding || ripple || glintAt || rainFrom) dirty = true;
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

/** A subject's label: its name in brackets, with its hours while the pointer is on it or a click has pinned it open. */
function labelText(i: number): string {
  const s = subjects[i];
  const name = [...s.name].length > NAME_MAX ? `${[...s.name].slice(0, NAME_MAX - 1).join("")}~` : s.name;
  return i === hotLabel || i === pinnedLabel ? `[${name} ${hoursText(s.minutes)}]` : `[${name}]`;
}

/** Finds each label's cell for the frame just rendered. A label shows once its bough has grown in. */
function placeLabels(grow: number): void {
  const wants: Want[] = [];
  for (const anchor of shape.anchors) {
    if (grow < anchor.birth + 0.06) continue;
    const at = raster.cellOf(anchor.at[0], anchor.at[1], anchor.at[2]);
    // Far off, the tree thins out to black (spec 3.4). Its labels go with it, so none is left hanging over empty land.
    if (at && at[2] < rig.cam.farFrom + rig.cam.farDepth * 0.5) wants.push({ id: anchor.subject, col: at[0], row: at[1], cells: raster.cellsOf(labelText(anchor.subject)), weight: subjects[anchor.subject].points });
  }
  labels = layout(wants, raster.cols, raster.rows, heldLabels);
  drawnLabels.length = 0;
  for (const p of labels) drawnLabels.push({ col: p.col, row: p.row, text: labelText(p.id), rgb: pack(subjectGlow(subjects[p.id].color), 1) });
  // The view can move under a pointer at rest (zoom, keys, a glide, the drift, a taller tree), so what the pointer is on is asked again after every layout.
  if (!press && pointerAt) hover(labelUnder(pointerAt.x, pointerAt.y));
}

/**
 * Shows the tree for the subjects' points as they are now. The shape is worked out whole, and only the mesh parts it changed are rebuilt: the trunk always,
 * and the subjects whose limbs moved (all of them while the trunk still grows, the studied one alone after that). The tree is continuous: one more point
 * only lengthens what is there.
 * Once it has gained about a cell of wood since the last glint, the limbs that grew glint once (spec 2.2). With motion paused the growth just appears.
 */
function regrow(): void {
  const next = treeShape({ seed, subjects });
  const gained = next.wood - glinted.wood >= GLINT_EVERY || next.limbs.length !== glinted.limbs.length;
  if (gained) {
    glintLimbs = paused ? undefined : newestGrowth(glinted, next);
    glinted = next;
    glintAt = glintLimbs && glintLimbs.size > 0 ? performance.now() : 0;
  } else if (!glintAt || performance.now() - glintAt >= GLINT_MS) {
    glintLimbs = undefined;
  }
  shape = next;
  // A rebuild while a glint is still fading keeps its marks: limb ids never change, so the same limbs go on glinting to the end.
  tree = treeMeshes.build(shape, subjects.map((s) => s.color), seed, glintLimbs);
  // A taller tree needs the camera a little further back.
  rig.frame(bounds());
  listBranches();
  redraw();
}

/** The subjects and their hours as text, for readers who cannot see the labels. */
function listBranches(): void {
  branches.replaceChildren(
    ...subjects.map((s) => {
      const item = document.createElement("li");
      item.textContent = `${s.name}: ${hoursText(s.minutes)}`;
      return item;
    }),
  );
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
  readout.textContent = `${isle.tris + treeSum("tris")} triangles, ${isle.verts + treeSum("verts")} vertices on the island, ${raster.cols}x${raster.rows} cells, ramp ${raster.glyphs}`;
  refreshSky();
}

function showMotion(): void {
  motion.textContent = paused ? "Motion: paused" : "Motion: on";
  motion.disabled = calm.matches;
  note.hidden = !calm.matches;
  // Replaying is motion, so the control only shows when motion is allowed.
  replay.hidden = paused || heldGrow !== null;
}

/**
 * Starts the goal rain (spec 2.9): a light rain of ' over the garden for about 15 s. P2 calls this when the day's goal is hit; until then ?rain shows it.
 * With motion paused there is no rain.
 */
function shower(): void {
  if (paused) return;
  showers++;
  rainFrom = performance.now();
  schedule();
}

function setPaused(next: boolean): void {
  paused = next;
  // Either way the finished garden shows: a pause never restarts the intro.
  growStart = -Infinity;
  // A pause is a wish for no motion, so a glide ends where it was going and the ring goes.
  rig.settle();
  ripple = undefined;
  glintAt = 0;
  glintLimbs = undefined;
  rainFrom = 0;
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
  schedule();
});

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
/** The label under a place in the window, given in CSS pixels. */
function labelUnder(clientX: number, clientY: number): number | undefined {
  if (!cell) return undefined;
  const box = canvas.getBoundingClientRect();
  const x = ((clientX - box.left) * canvas.width) / box.width - origin.x;
  const y = ((clientY - box.top) * canvas.height) / box.height - origin.y;
  return labelAt(labels, Math.floor(x / cell.w), Math.floor(y / cell.h));
}

/** Marks the label under the pointer, so it shows its hours. */
function hover(next: number | undefined): void {
  if (next === hotLabel) return;
  hotLabel = next;
  canvas.classList.toggle("on-label", next !== undefined);
  redraw();
}

canvas.addEventListener("pointerleave", () => {
  pointerAt = undefined;
  hover(undefined);
});
canvas.addEventListener("pointermove", (e) => {
  pointerAt = { x: e.clientX, y: e.clientY };
  if (!press) hover(labelUnder(e.clientX, e.clientY));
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
  if (!press.drag && !press.zoomed && e.button === 0 && e.timeStamp - press.at <= CLICK_MS) {
    const label = labelUnder(e.clientX, e.clientY);
    // shortcut: a click on a label pins its hours open (a touch screen has no hover). It opens the Subject panel once that exists (P2).
    if (label === undefined) travelTo(e.clientX, e.clientY);
    else {
      pinnedLabel = pinnedLabel === label ? undefined : label;
      redraw();
    }
  }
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
}

/** ?live: study the first subject at this many points a second, so growth can be watched without waiting for real minutes. */
function startLive(rate: number): void {
  let before = performance.now();
  setInterval(() => {
    const now = performance.now();
    const first = subjects[0];
    if (!document.hidden && first) {
      const gain = (rate * (now - before)) / 1000;
      first.points += gain;
      first.minutes += gain;
      regrow();
    }
    before = now;
  }, LIVE_MS);
}

readout.hidden = !query.has("fps");
listBranches();
const live = flag("live", 0);
if (live > 0) startLive(live);
if (query.has("rain")) shower();
showMotion();
// Measure glyphs only once the bundled font is ready, or the atlas would hold a fallback face.
document.fonts.load(`16px "${FONT_FAMILY}"`).then(start, start);
