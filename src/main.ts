// Entry point: the garden as shaded 3D ASCII on black. Dev flags: ?fps (frame cost), ?grow=0.5, ?yaw=40, ?zoom=2, ?hour=22, ?points=600 (growth to show), ?seed=7 (which garden), ?cell=3 (glyph width in CSS px), ?glow=1 (share of the glow layer),
// ?subjects=9 (how many placeholder subjects the tree has), ?leaf=0.1 (leaf density of every bough), ?live=30 (points a second studied in the first subject, to watch the tree grow),
// ?rain (the goal rain, as when the day's goal is hit), ?dev (window.__tilth: the store and the garden, for driving sessions without a UI),
// ?plants=24 (that many demo base plants instead of the store's, slot i taking catalogue species i mod 24; the land, not the tree, grows to at least 10 points a plant, as real sessions would grow it),
// ?animals=all or ?animals=snail,rabbit (those animals unlocked instead of the store's), ?animalsMax=5 (the on-screen cap, 0 to 5, instead of the store's animals.max),
// ?visitor=gold-hare, silver-fox or white-stag (that lucky visitor in the garden instead of the store's Garden.visit; ?visitor=none shows none),
// ?decor=all or ?decor=bench,pond (those decorations instead of the store's; the land grows to at least the 30 hours the first one takes),
// ?opening=1.5 (the opening held still at that second, for pictures; ?opening=0 leaves the launch's out).
// The garden's seed, subjects and points come from the store (state/store.ts). ?points, ?subjects and ?live show demo.json's placeholder subjects instead.
// P7, the window's life (spec 2.8, 2.11): the store is first asked whether the garden could be opened (if not, nothing is drawn and the shell shows the
// recovery page); nothing is drawn and nothing is marked seen while the main window is hidden, whatever the web view says of its own visibility; and when
// another garden takes this one's place (an import, a recovery) everything drawn is built again from it, with no reload.

import demo from "../assets/catalog/demo.json";
import { ANIMALS, ANIMALS_MAX_DEFAULT, ANIMALS_MAX_LIMIT, type Box, Herd, perchesOf } from "./render/animals";
import { type Bounds, type Camera, COMPOSER_PX, DRIFT, Rig, pointUnder, viewOf } from "./render/camera";
import { askedDecor, DecorBed } from "./render/decorations";
import { buildMesh, ISLAND_EDGE, islandGround, type Mesh, subjectGlow, type Thing, TreeMeshes } from "./render/garden";
import { type Held, hoursText, labelAt, layout, type Placed, type Want } from "./render/labels";
import { CAM_FROM, CAM_TO, END, greetingAt, type OpeningFrame, type OpeningIn, openingAt, REPLAY_END, REST, seedCells } from "./render/opening";
import { rainAt, showerEnd } from "./render/rain";
import { type Backdrop, type Label, type Mark, pack, Raster, type Veil, type Wake } from "./render/raster";
import { buildSky, isNight } from "./render/sky";
import { CAP_TILES, CAP_VERTS, Terrain } from "./render/terrain";
import { demoPlants, type PlantIn, PlantBed, placeFor, groundFor } from "./render/plants";
import { leafDensity, newestGrowth, type SubjectIn, type TreeShape, treeShape } from "./render/tree";
import { inTreeOrder } from "./state/garden-rules";
import { devStore, type Garden, type Recovery, store, type WhatsNew } from "./state/store";
import { CELL, FONT_FAMILY, GLOW, SKY, subjectColor } from "./theme";
import type { Box as Spot, GardenHost, OpeningState } from "./ui/host";
import { visitDue } from "./ui/lucky-rules";
import { pinchDist } from "./ui/mac-rules";
import { mountShell } from "./ui/shell";
import { dayWatch } from "./ui/shell-rules";
import { SeenWatch, windowShown } from "./ui/visits-life";
import { replaced, shownAtLoad } from "./ui/visits-rules";
import { macPage } from "./ui/webkit";
import { hash32, newSeed, SPACING, worldReach } from "./world/world";

/** The island and what stands on it, in the order it is built. The study tree is a mesh of its own, and the grown world's plots are added around them each frame. */
const GARDEN: Thing[] = [{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }];
/** The seed of light's colour: a warm white, as the specks over a garden are. */
const SEED_RGB = [1, 0.94, 0.72];
/** While the opening is still dark, a frame may spend this long in all on building the land it is about to light, since it draws next to nothing. */
const DARK_BUILD_MS = 16;
/** An opening that is owed and has had no frame for this many seconds with the window in sight is given up. */
const FRAMELESS_S = 4;
/** Should no frame come to end the opening (the window was hidden under it), it is ended this long after its time. */
const OPENING_SLACK_MS = 600;
const FRAME_MS = 1000 / 30;
const SKY_REFRESH_MS = 15_000;
/** How often the garden checks whether the store's calendar day has turned over (leaves thin by the day). */
const DAY_CHECK_MS = 60_000;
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
/** Share of the far fade by which a crown's cells are down to their dimmest colour, and that colour's share of full (raster.ts: an unlit cell keeps 0.22). */
const LABEL_DARK = 0.2;
const LABEL_KEEP = 0.22;
/** A label dimmer than this is left out: at that point its crown has almost thinned away too. */
const LABEL_LEAST = 0.05;
/** Time a paused frame may spend building land, once input has been quiet this long. While the user moves the view the usual budget holds, so it stays responsive. */
const PAUSED_BUILD_MS = 50;
const QUIET_MS = 250;
/** With ?live, the tree is rebuilt at most this often. */
const LIVE_MS = 500;
/** How far from the trunk's middle the animals roam: the island, inside its rim (it dips to 0.935 of its 5.3 radius). */
const ROAM = 4.8;
/** The trunk's foot with its root flare is this many times its girth across (garden.ts: root lobes swell the foot by up to 0.6). */
const ROOT_FLARE = 1.6;
/** How long the view must rest before the shell's placed cards are told it moved (a what's-new card, a tour step). */
const VIEW_REST_MS = 300;
/** Shares of the idle drift's reach at which the tree is projected, for the room it takes over a whole drift. */
const SWEEP = [-1, -0.5, 0, 0.5, 1];
/** The least a part of the tree counts for on screen, in CSS px to each side. */
const MARK_MIN = 4;
/** How far out from the trunk the first base plants stand, and how tall they are, in world units: the ground a tour step points at. */
const FOOT_RING = 2.8;
const FOOT_TALL = 0.9;
/** Longest subject name a label shows, in letters. */
const NAME_MAX = 14;
/** Share of the camera's distance one arrow key press moves the view. */
const KEY_STEP = 0.12;
// Kept in this browser before P2. The store's settings and tree.seed hold them now: each is read once to carry an existing garden over, and is the
// fallback only while the store cannot be reached.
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
function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The wish is lost on reload, nothing more.
  }
}
function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // It is read only while the store has no value of its own, so a key left behind does no harm.
  }
}

const query = new URLSearchParams(location.search);
// A Mac's web view needs a little help before anything is clicked (ui/webkit.ts). Nothing happens elsewhere.
macPage();
/** A number given in the address, or the fallback when it is missing or not a number. */
function flag<T>(name: string, fallback: T): number | T {
  const raw = query.get(name);
  return raw !== null && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
}
const heldGrow = flag("grow", null);
/** ?opening: the second the opening is held still at, or 0 for a page that plays none. */
const askedOpening = flag("opening", null);
const heldOpening = askedOpening !== null && askedOpening > 0 ? askedOpening : null;
const heldHour = flag("hour", null);
const givenPoints = flag("points", null);
const points = Math.max(0, givenPoints ?? 0);
const liveRate = flag("live", 0);
/** ?plants=N: N demo base plants instead of the store's. */
const demoPlantCount = flag("plants", null);
/** Checks and screenshots show demo.json's placeholder subjects, not the store's: with ?points, ?subjects or ?live. */
const placeholder = givenPoints !== null || query.has("subjects") || liveRate > 0;
/** Glyph cell in CSS pixels. The height keeps the theme's shape. */
const cellWidth = Math.min(12, Math.max(2, flag("cell", CELL.w)));
const cellCss = { w: cellWidth, h: (cellWidth * CELL.h) / CELL.w };
/** Share of the glow layer drawn, 0 to 1. Less glow shows each glyph more plainly. */
const glowShare = Math.min(1, Math.max(0, flag("glow", GLOW)));

/** The seed this browser kept before P2, if any. The store takes it the first time, so an existing garden keeps its world. */
function legacySeed(): number | undefined {
  const kept = stored(SEED_KEY);
  // Digits only: Number("") is 0, which would pass for a seed.
  return kept !== null && /^\d+$/.test(kept) && Number(kept) <= 4294967295 ? Number(kept) : undefined;
}

/** Only while the store cannot be reached: the seed kept in this browser, or one drawn now and kept. */
function localSeed(): number {
  const kept = legacySeed();
  if (kept !== undefined) return kept;
  const drawn = newSeed();
  keep(SEED_KEY, String(drawn));
  return drawn;
}

/** The garden as the store has it, or nothing when the store cannot be reached: then the bare island shows and nothing is saved. */
async function loadGarden(legacy?: number): Promise<Garden | undefined> {
  try {
    return await store.getGarden(legacy);
  } catch (e) {
    console.error("Tilth: the store could not be read.", e);
    return undefined;
  }
}

function need<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`The page is missing ${selector}`);
  return found;
}
const canvas = need<HTMLCanvasElement>("#view");
const glow = need<HTMLCanvasElement>("#glow");
const readout = need<HTMLOutputElement>("#fps");
const branches = need<HTMLUListElement>("#branches");
function pen(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const made = target.getContext("2d");
  if (!made) throw new Error("2D canvas is not available");
  return made;
}
const ctx = pen(canvas);
const glowCtx = pen(glow);

/** A subject as the garden shows it: from the store, or a placeholder from demo.json behind the dev flags. */
interface Subject extends SubjectIn {
  name: string;
  color: string;
  /** Focused minutes, for the label's hours. */
  minutes: number;
}

/** The placeholder subjects, for checks only (?points, ?subjects, ?live). ?points shares that many points among them as demo.json does; without it they keep demo.json's own. */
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

/** The local calendar day of a time, as a key: two times with the same key fall on the same day. */
function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * The store's subjects in the tree's order (spec 2.6): each section's in turn, then those in no section. A bough is keyed by the subject's id, so a rename
 * never re-rolls it. Hours come from points: focused minutes weighed by P3's multipliers. Leaves come from the subject's real minutes on each of the last
 * 7 days (spec 2.2), which the store works out on its own clock and calendar.
 */
function storedSubjects(from: Garden | undefined): Subject[] {
  if (!from) return [];
  const leaf = flag("leaf", null);
  return inTreeOrder(from.sections, from.subjects).map((s) => ({
    key: s.id,
    name: s.name,
    color: s.color,
    points: s.points,
    minutes: s.points,
    leaf: leaf === null ? leafDensity(s.week) : Math.min(1, Math.max(0, leaf)),
  }));
}

/** Why the garden cannot be opened, or null when it is open: asked before anything else about the garden (spec 2.11 "Recovery"). */
async function askRecovery(): Promise<Recovery | null> {
  try {
    return await store.getRecovery();
  } catch (e) {
    console.error("Tilth: the store would not say whether the garden is open.", e);
    return null;
  }
}
/**
 * What "tilth://shown" has said since the page began to load. It is listened for before the window is asked whether it is up, so a window opened from
 * the tray while the page is still loading is not missed: an event that comes after the answer, and before the garden is built, is kept here and acted
 * on then (`heard`, set once setShown can be called).
 */
const shownSaid: { last?: boolean; heard?: (up: boolean) => void } = {};
const hearingShown = store
  .onShown((event) => {
    shownSaid.last = event.shown;
    shownSaid.heard?.(event.shown);
  })
  .catch((e: unknown) => console.error("Tilth: the window's hiding and showing cannot be heard.", e));
/** What the store said as the page loaded. A check's still of placeholder subjects asks the store for no garden, so it is not asked this either. */
const recovery = placeholder ? null : await askRecovery();
/** The garden cannot be opened yet: the shell shows the recovery page in its place, nothing is drawn, and the store is asked nothing about a garden. */
let shut = recovery !== null;
await hearingShown;
/** The window's own answer, asked once the page is listening. The dev flag `?hidden` opens the page as a start at login does, until `__tilth.shown(true)`. */
const shownAsked = query.has("hidden") ? false : await windowShown();
/**
 * Whether the main window is up. A start at login leaves it hidden and sends no event until it is first shown, so the window is asked (spec 2.8); an
 * event that came meanwhile is newer than its answer. While the window is hidden no frame is drawn and nothing is marked seen, whatever the web view
 * says about its own visibility.
 */
let shown = shownAtLoad(shownAsked, shownSaid.last);
// The first read passes the seed this browser kept before P2, so an existing garden keeps its world.
let garden = shut ? undefined : await loadGarden(legacySeed());
const givenSeed = flag("seed", null);
/** The garden's seed. A garden that is shut has none yet, and nothing is drawn from it. */
let seed = givenSeed !== null ? givenSeed >>> 0 : (garden?.seed ?? (shut ? 0 : localSeed()));
let subjects = placeholder ? demoSubjects() : storedSubjects(garden);
/** Points the land has grown from: the store's total, or ?points with the placeholders (plus what ?live has studied). */
let land = placeholder ? points : (garden?.totalPoints ?? 0);
/** Every plant is a session of 10 minutes or more, so demo plants come with at least the land those sessions would have grown. Only the land: the tree keeps the store's total. */
/** ?decor: the dev flag's decorations instead of the store's unlocks. They stand on the land past the island, so the land comes with them: the 30 hours the first one takes. */
const decorFlag = query.get("decor");
const DECOR_LAND = 1800;
const demoLand = Math.max(demoPlantCount !== null ? 10 * Math.max(0, Math.floor(demoPlantCount)) : 0, decorFlag !== null ? DECOR_LAND : 0);
land = Math.max(land, demoLand);
/**
 * All the garden's points for the trunk, which keeps a deleted subject's study: the store's total, never the land ?plants adds (a trunk with no
 * branches to match would be no garden anyone could grow). The placeholders have no total beyond their own.
 */
const treeTotal = (): number | undefined => (placeholder ? undefined : (garden?.totalPoints ?? 0));
const isle = buildMesh(GARDEN);
let shape = treeShape({ seed, subjects, total: treeTotal() });
/** The shape whose growth was last shown with a glint. Growth is measured against it. */
let glinted: TreeShape = shape;
/** The tree in parts (trunk, one mesh a subject, the tuft), so a minute of study rebuilds only the parts it changed. */
let treeMeshes = new TreeMeshes();
let tree = treeMeshes.build(shape, subjects.map((s) => s.color), seed);
const treeSum = (key: "tris" | "verts"): number => tree.reduce((sum, m) => sum + m[key], 0);
const raster = new Raster();
/** What the camera frames: the island and the tree, with the island's turf to its rim in sight above the composer. */
const bounds = (): Bounds => {
  const head = Math.max(...tree.map((m) => m.top));
  return { top: Math.max(isle.top, head), floor: isle.floor, head, edge: ISLAND_EDGE };
};
/** The camera as a garden opens: framed on the island and the tree, at the heading and zoom the address asks for. */
function openingRig(): Rig {
  const made = new Rig(bounds());
  made.heading = flag("yaw", 0) * (Math.PI / 180);
  made.zoomTo(made.cam.home / flag("zoom", 1));
  // The land ends at the last finished ring. The ring being filled lies one spacing further out, so travel reaches that far.
  made.limit = (x, z) => worldReach(seed, land, x, z) + SPACING;
  return made;
}
let rig = openingRig();
let terrain = new Terrain(seed, land);
/** The base plants around the tree (spec 2.3): placed by slot, built when first in view, whole near the camera's target and simple further off. */
let bed = new PlantBed(seed);
/** The plants as last given, for the animals, who keep off them: the store's (Garden.plants), or ?plants' demo plants. Those of the first read are there on opening. */
let plantList: readonly PlantIn[] = demoPlantCount !== null ? demoPlants(demoPlantCount) : (garden?.plants ?? []);
bed.set(plantList);
/** The animals roaming around the tree (spec 2.4): the store's unlocks of kind 'animal' and its animalsMax, or ?animals and ?animalsMax for checks. */
let herd = new Herd(seed);
/** ?animals: the dev flag's animals instead of the store's unlocks. ?animalsMax alone overrides only the cap. */
const askedAnimals = query.get("animals");
const askedMax = flag("animalsMax", null);
function showAnimals(from: Garden | undefined): void {
  const ids =
    askedAnimals !== null
      ? askedAnimals === "all"
        ? ANIMALS.map((a) => a.id)
        : askedAnimals.split(",").map((id) => id.trim())
      : (from?.unlocks ?? []).filter((u) => u.kind === "animal").map((u) => u.ref);
  const cap = askedMax !== null ? askedMax : (from?.animalsMax ?? ANIMALS_MAX_DEFAULT);
  herd.setAnimals(ids, Math.min(ANIMALS_MAX_LIMIT, Math.max(0, Math.floor(cap))));
}
showAnimals(garden);
/** ?visitor: the dev flag's lucky visitor instead of the store's (any other word, such as "none", shows none). */
const askedVisitor = query.get("visitor");
/** The visit the garden last showed, as its visitor and when it came: a read that finds another has seen one arrive. */
let visitShown: string | null = null;
const visitKey = (from: Garden | undefined): string | null => (from?.visit ? `${from.visit.visitor}@${from.visit.arrivedAt}` : null);
/**
 * Shows the lucky visitor that is here (spec 2.15): the store's Garden.visit, or ?visitor's. One that has come since the last read (`news`) comes in
 * from the island's edge with a glint, unless motion is paused: then it is simply there. One that was here when the garden was opened is simply there too.
 */
function showVisitor(from: Garden | undefined, news = false): void {
  const key = askedVisitor !== null ? askedVisitor : visitKey(from);
  const came = news && key !== null && key !== visitShown;
  visitShown = key;
  herd.setVisitor(askedVisitor !== null ? askedVisitor : (from?.visit?.visitor ?? null), came && !paused);
}
/** The decorations round the garden (spec 2.5): the store's unlocks of kind 'decor', or ?decor's. Each stands where the seed and its id put it. */
let decor = new DecorBed(seed);
decor.setLand(land);
/** The decorations as last given, to tell whether a read changed them. Those of the first read are there on opening. */
let decorIds: readonly string[] = [];
const decorOf = (from: Garden | undefined): string[] => (decorFlag !== null ? askedDecor(decorFlag) : (from?.unlocks ?? []).filter((u) => u.kind === "decor").map((u) => u.ref));
decorIds = decorOf(garden);
decor.set(decorIds);
/** Tells the animals about the garden as it is now: the island, the trunk's foot, the plants' places, the decorations and the perches over the limbs' tips. */
function showLand(): void {
  herd.setLand({
    radius: ROAM,
    groundAt: (x, z) => islandGround(Math.hypot(x, z)),
    trunk: ROOT_FLARE * shape.girth,
    trunkTop: shape.height,
    plants: plantList.map((p) => {
      const at = placeFor(p.slot);
      return [at.x, at.z] as const;
    }),
    obstacles: decor.obstacles(),
    perches: perchesOf(shape),
  });
}
showLand();
/** Boxes of cells the animals keep from resting over: the labels' plates as last placed, and the newest growth while it glints. Reused every frame. */
const avoid: Box[] = [];
/** With ?dev, every frame drawn: when, how long after the one before, and what it cost (ms), the opening's second (-1 when none plays), and its camera. */
const frameLog: { at: number; gap: number; work: number; pick: number; opening: number; dist: number; yaw: number }[] | undefined = query.has("dev") ? [] : undefined;
/** The meshes of one frame: the island first, then the plots in view. Reused so a frame allocates nothing for it. */
const scene: Mesh[] = [];
/** The cells of the opening's seed of light in one frame. */
const marks: Mark[] = [];

const calm = matchMedia("(prefers-reduced-motion: reduce)");
/** The Pause motion wish, "on" or "paused": the store's 'motion' setting, or this browser's own while the store cannot be reached. */
let motionWish = garden ? (garden.settings.motion ?? stored(MOTION_KEY)) : stored(MOTION_KEY);
// A wish kept in this browser before P2 moves into the store once.
if (garden && garden.settings.motion === undefined && (motionWish === "on" || motionWish === "paused")) {
  store.setSetting("motion", motionWish).then(
    () => forget(MOTION_KEY),
    (e: unknown) => console.error("Tilth: the motion setting could not be saved.", e),
  );
}
function saveMotion(next: "on" | "paused"): void {
  motionWish = next;
  if (!garden) return keep(MOTION_KEY, next);
  store.setSetting("motion", next).catch((e: unknown) => {
    console.error("Tilth: the motion setting could not be saved.", e);
    keep(MOTION_KEY, next);
  });
}
const storedPause = (): boolean => motionWish === "paused";
// A held growth value is a still to look at, so it starts paused too; so does the opening held at one second.
let paused = calm.matches || heldGrow !== null || heldOpening !== null || storedPause();
showVisitor(garden);
let cell: { w: number; h: number } | undefined;
let origin = { x: 0, y: 0 };
/** Device pixels the scene is fitted to. The sky sizes its disc against it. */
let fitted = 1;
/**
 * Device pixels at the window's foot the camera frames the garden above: the composer (COMPOSER_PX at the window's scale) and one row of glyphs over
 * it, since a glyph is drawn whole or cut, and the island's edge is to show whole.
 */
let covered = 0;
let sky: Backdrop | undefined;
let night = false;
/** Motion shown so far, in ms. It stands still while paused, so nothing jumps on resume. */
let clock = 0;
let dirty = true;
/** The press under way: which pointer, where and when it began, whether it has moved far enough to be a drag, and whether the wheel turned since. */
let press: { id: number; x: number; y: number; at: number; drag: boolean; zoomed: boolean; lastX: number; lastY: number } | undefined;
/** The ring spreading from the last click, from the place clicked (a crown as well as the ground), and when it began. */
let ripple: { x: number; y: number; z: number; at: number } | undefined;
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
/** The latest size the observer reported, applied by the next frame the 30 fps gate lets through. A burst of callbacks costs one resize. */
let wanted: { w: number; h: number } | undefined;
/** When the user last moved the view. */
let inputAt = -Infinity;
/** The 30 fps grid's last step, and when the last frame was really drawn. */
let last = 0;
let drawnAt = 0;
/** Frames drawn since the page loaded, for checks that none is drawn while the window is hidden. */
let drawnFrames = 0;

let frames = 0;
let workSum = 0;
let workMax = 0;
let projectSum = 0;
/** Of the mesh time, the part spent finding plots and building their meshes. */
let pickSum = 0;
let pickMax = 0;
let gapSum = 0;
let gapMax = 0;

/** Whether a frame may be drawn: the main window is up, the web view agrees, and there is a garden to draw. */
const drawable = (): boolean => shown && !document.hidden && !shut;

// ---- The opening (render/opening.ts): what a garden shows in its first seconds in sight. ----

const root = document.documentElement;
const titleCard = need<HTMLElement>("#opening");
const greeting = need<HTMLElement>("#opening-greeting");
/** The shares of the shell's parts and of the name that the opening sets on the page, as custom properties (opening.css reads them). */
const SHARES = ["--opening-rail", "--opening-top", "--opening-composer", "--opening-title"] as const;
const shareSet = new Map<string, string>();
function setShare(name: (typeof SHARES)[number], value: number): void {
  const text = value >= 1 ? "1" : value <= 0 ? "0" : value.toFixed(3);
  if (shareSet.get(name) === text) return;
  shareSet.set(name, text);
  (name === "--opening-title" ? titleCard : root).style.setProperty(name, text);
}

/**
 * The opening that is owed or under way. Its clock starts with the first frame that is drawn, so a garden started hidden at login plays it when its
 * window first shows, and one whose page loads slowly loses none of it. `replay`: its growth and camera alone, with the shell left as it is (Replay
 * growth, and another garden put in this one's place).
 */
interface Playing {
  replay: boolean;
  /** The frame time it began at, once it has. */
  from: number | undefined;
  /** The second at which a key, a click or the wheel ended it. */
  skipAt?: number;
  size: OpeningIn;
  /** Where the seed lands and its light spreads from. */
  heart?: [x: number, y: number, z: number];
  /** Ends it should no frame come to: before it begins, a watch on the window; once begun, its own time and a little over. */
  timer?: ReturnType<typeof setTimeout>;
}
let opening: Playing | undefined;
/** Where the shell stands in it: waiting unseen, arrived and fading in, or all there. The shell's own parts follow it (host.onOpening). */
let openingState: OpeningState = "done";
const openingListeners = new Set<() => void>();
function setOpeningState(next: OpeningState): void {
  if (next === openingState) return;
  openingState = next;
  // The page's styles hide the shell while it waits and fade its parts in by their shares once it has arrived.
  if (next === "done") root.removeAttribute("data-opening");
  else root.setAttribute("data-opening", next);
  for (const listener of [...openingListeners]) listener();
}

/** The tree's size as the opening needs it: its height, and the grow value by which all of it has been born and has grown in. */
function treeSize(): OpeningIn {
  let full = 0;
  for (const m of tree) {
    for (let i = 0; i < m.verts; i++) {
      const end = m.birth[i] + m.span[i];
      if (end > full) full = end;
    }
  }
  return { height: shape.height, full: Math.min(1, full) };
}

const hourNow = (): number => {
  const date = new Date();
  return heldHour ?? date.getHours() + date.getMinutes() / 60;
};

/** How far from the trunk the view may rest and still have the seed land at the tree's foot. */
const HEART_REACH = 9;
/**
 * Where the seed lands and its light spreads from: the foot of the tree. A replay asked for far out on the land, with the tree out of the middle of
 * the view, has it land where the view rests instead, so the light still runs out from the middle of the picture. Fixed once the opening has begun.
 */
function heartOf(o: Playing): [number, number, number] {
  if (o.heart) return o.heart;
  const [x, , z] = rig.cam.target;
  const far = o.replay && Math.hypot(x, z) > HEART_REACH;
  const heart: [number, number, number] = far ? [x, groundFor(x, z, seed), z] : [0, islandGround(0), 0];
  if (o.from !== undefined) o.heart = heart;
  return heart;
}

/** Owes the garden an opening: all of it, or (`replay`) its growth and camera alone. None with motion paused, or over a still held with ?grow. */
function play(replay: boolean): void {
  endOpening();
  // ?opening=0 leaves out the launch's opening; Replay growth still replays.
  if ((paused && heldOpening === null) || heldGrow !== null || (askedOpening === 0 && !replay)) return;
  const owed: Playing = { replay, from: undefined, size: treeSize() };
  opening = owed;
  // The shell waits on the first frame. Should none come while the window is in sight (the garden cannot be drawn at all), it is not kept waiting.
  let waited = 0;
  owed.timer = setInterval(() => {
    if (opening !== owed || owed.from !== undefined) return;
    waited = drawable() ? waited + 1 : 0;
    if (waited >= FRAMELESS_S) endOpening();
  }, 1000);
  if (!replay) {
    // The words are set in the shell's own face, whatever it is.
    titleCard.style.fontFamily = getComputedStyle(shellRoot).fontFamily;
    greeting.textContent = greetingAt(hourNow());
    setOpeningState("wait");
  }
  redraw();
}

/** The opening's frame for a frame time: at rest when none plays. The first frame starts its clock. */
function openingFrame(now: number): OpeningFrame {
  const o = opening;
  if (!o) return REST;
  if (o.from === undefined) {
    o.from = now;
    clearInterval(o.timer);
    o.timer = heldOpening === null ? setTimeout(endOpening, (o.replay ? REPLAY_END : END) * 1000 + OPENING_SLACK_MS) : undefined;
  }
  const f = openingAt(heldOpening ?? (now - o.from) / 1000, o.size, o);
  if (!f.done) return f;
  endOpening();
  return REST;
}

/** Shows the frame's part of the page: the name and greeting, and the shell's arrival. */
function showOpening(f: OpeningFrame): void {
  if (!opening || opening.replay) return;
  if (f.shell && openingState === "wait") setOpeningState("in");
  setShare("--opening-rail", f.rail);
  setShare("--opening-top", f.top);
  setShare("--opening-composer", f.composer);
  setShare("--opening-title", f.title);
  titleCard.hidden = !(f.title > 0);
}

/** Ends the opening at once, wherever it was: the finished garden and the whole shell are there. */
function endOpening(): void {
  const o = opening;
  if (!o) return;
  opening = undefined;
  // One call clears either kind of timer.
  clearTimeout(o.timer);
  for (const m of tree) delete m.grow;
  titleCard.hidden = true;
  for (const name of SHARES) (name === "--opening-title" ? titleCard : root).style.removeProperty(name);
  shareSet.clear();
  setOpeningState("done");
  // What is placed by the view (a card clear of the tree) measures it again now that it rests.
  viewMoved();
  redraw();
}

/**
 * A key, a click, a tap or the wheel ends the opening (so does the tray or a menu asking for the composer or Settings): the shell is there to use at
 * once, and everything else settles within a fifth of a second (opening.ts SKIP). One that has not begun yet is simply not played.
 */
function skipOpening(): void {
  const o = opening;
  if (!o || o.skipAt !== undefined) return;
  if (o.from === undefined || heldOpening !== null) return endOpening();
  o.skipAt = Math.max(0, (performance.now() - o.from) / 1000);
  if (!o.replay && openingState === "wait") setOpeningState("in");
  redraw();
}
// In the capture phase, so the shell is back before the key or click does its own work. A key is never swallowed: an arrow still pans, Tab still
// moves on. A press or the wheel while the shell is still unseen is, since it was aimed at nothing that could be seen.
window.addEventListener("keydown", () => skipOpening(), true);
for (const type of ["pointerdown", "wheel"] as const) {
  window.addEventListener(
    type,
    (e) => {
      if (!opening) return;
      const unseen = openingState === "wait";
      skipOpening();
      if (!unseen) return;
      e.stopPropagation();
      e.preventDefault();
    },
    { capture: true, passive: false },
  );
}
/**
 * In the dark, before the seed has landed, the land the opening is about to light is built: for the view it ends on and for one halfway back, after
 * the frame's own. A dark frame draws next to nothing, so it has the time; the seed still falls at the frame rate. Returns the ms it spent.
 */
const scratch: Mesh[] = [];
function buildAhead(now: number, o: Playing, budget: number): number {
  const began = performance.now();
  const mid = openingAt((CAM_FROM + CAM_TO) / 2, o.size, o);
  for (const cam of [rig.cam, rig.seen(mid.zoom, mid.yaw, mid.pitch)]) {
    const view = viewOf(cam);
    scratch.length = 0;
    for (const pick of [
      (ms: number) => terrain.pick(cam, view, scratch, ms),
      (ms: number) => bed.pick(cam, view, scratch, now, ms),
      (ms: number) => decor.pick(cam, view, scratch, now, night, ms),
    ]) {
      const left = budget - (performance.now() - began);
      if (left <= 0.5) break;
      pick(left / 2);
    }
  }
  scratch.length = 0;
  return performance.now() - began;
}
/** The camera the last frame was drawn through: the rig's own, but for the opening's. A click lands by it. */
let eye: Camera = rig.cam;

/** Asks for one frame. While paused this is the only thing that makes one happen. */
function schedule(): void {
  if (raf === 0 && drawable()) raf = requestAnimationFrame(tick);
}

function redraw(): void {
  dirty = true;
  schedule();
}

function tick(now: number): void {
  raf = 0;
  if (!drawable() || (!cell && !wanted) || (paused && !dirty)) return;
  // 30 fps cap: a frame that comes early waits for the next one. A new size is applied in the same step, since resizing clears the canvas; until then the
  // old frame stays, stretched by the page.
  if (gateOpen(now)) {
    if (wanted) {
      resize(wanted.w, wanted.h);
      wanted = undefined;
    }
    if (cell) draw(now, cell);
  }
  if (!paused || dirty) schedule();
}

/**
 * Whether a frame may be drawn now. Frames keep to a 30 a second grid: each draw moves the grid on by one frame, not to the moment it was drawn, so 2 ms of
 * slack for a frame that comes a little early never adds up to more than 30 a second, on any display. After a pause or a hidden spell the grid starts again.
 */
function gateOpen(now: number): boolean {
  return now - last >= FRAME_MS - 2;
}

function draw(now: number, size: { w: number; h: number }): void {
  drawnFrames++;
  const gap = now - drawnAt;
  drawnAt = now;
  last = now - last >= 2 * FRAME_MS - 2 ? now : last + FRAME_MS;
  dirty = false;
  // A long gap is a pause or a hidden window, not motion to catch up on.
  if (!paused) clock += Math.min(gap, 100);
  // The opening, while it plays: how far the garden has grown, where its light has reached, and where the camera stands against the rig's own view.
  const f = openingFrame(now);
  const grow = heldGrow ?? f.grow;
  showOpening(f);
  rig.aim(clock);
  if (rig.gliding) rig.step(Math.min(gap, 100));
  const cam = rig.seen(f.zoom, f.yaw, f.pitch);
  const view = viewOf(cam);
  eye = cam;
  // The tree rises on its own time. Its meshes are rebuilt as it grows, so each frame marks the ones there are.
  if (opening) for (const m of tree) m.grow = f.tree;
  const heart = opening ? heartOf(opening) : undefined;
  const wake: Wake | undefined = heart && f.wake < Infinity ? { x: heart[0], y: heart[1], z: heart[2], r: f.wake, crest: f.crest } : undefined;
  // Nothing is lit yet: the frame draws next to nothing, so it has time to build the land the light is about to reach.
  const dark = opening !== undefined && f.wake <= 0 && heldOpening === null;
  const age = ripple ? Math.max(0, (now - ripple.at) / RIPPLE_MS) : 1;
  if (age >= 1) ripple = undefined;
  const glintAge = glintAt ? Math.max(0, (now - glintAt) / GLINT_MS) : 1;
  if (glintAge >= 1) glintAt = 0;

  const began = performance.now();
  scene.length = 0;
  scene.push(isle, ...tree);
  // Animals move on the motion clock, which stands still while paused, so a paused frame finds them exactly where they were.
  const sight = { cam, view, rowPx: raster.rowPx };
  herd.update(clock / 1000, { night, paused, avoid: avoidBoxes(), project: (x, y, z) => raster.cellFrom(sight.cam, sight.view, x, y, z), depthAt: (col, row) => raster.depthAt(col, row), sight });
  herd.meshes(sight.cam, sight.view, scene, sight.rowPx);
  // Paused, the finished garden should show at once (spec 3.4), so a frame may build for longer and the land comes in a few frames, not over seconds.
  // Not while the view is being moved, though: then a long frame would make every step of the move lag.
  const quiet = paused && now - inputAt >= QUIET_MS;
  const budget = quiet ? PAUSED_BUILD_MS : undefined;
  bed.pick(cam, view, scene, now, budget);
  decor.pick(cam, view, scene, now, night, budget);
  terrain.pick(cam, view, scene, budget);
  if (dark && opening) buildAhead(now, opening, DARK_BUILD_MS - (performance.now() - began));
  const picked = performance.now();
  raster.render(cam, grow, clock / 1000, scene, glintAt ? GLINT_LIGHT * (1 - glintAge) ** 2 : 0, wake);
  const projected = performance.now();
  placeLabels(opening ? f.tree : grow, f.labels);
  // The seed of light falls to the cell the tree's foot is drawn in.
  let veil: Veil | undefined;
  if (opening) {
    const foot = f.seed && heart ? raster.cellFrom(cam, view, heart[0], heart[1], heart[2]) : undefined;
    marks.length = 0;
    if (foot) for (const c of seedCells(f.seed, foot[0], foot[1], raster.cols, raster.rows)) marks.push({ col: c.col, row: c.row, glyph: c.glyph, rgb: dim(pack(SEED_RGB, 1), c.light) });
    veil = { sky: f.sky, marks };
  }
  if (rainFrom && now - rainFrom >= showerEnd(raster.rows)) rainFrom = 0;
  const rain = rainFrom ? rainAt(hash32(seed, showers), raster.cols, raster.rows, Math.max(0, now - rainFrom)) : undefined;
  raster.paint(ctx, origin.x, origin.y, sky, ripple && { x: ripple.x, y: ripple.y, z: ripple.z, age }, drawnLabels, rain, veil);
  // Plots, plants and decorations that had to wait for their mesh, a plant or decoration growing in, a glide, a ripple, a glint and rain all need another frame, paused or not.
  // So does an opening that plays (one held still for a picture does not).
  if (terrain.waiting || bed.waiting || bed.busy || decor.waiting || decor.busy || rig.gliding || ripple || glintAt || rainFrom || (opening && heldOpening === null)) dirty = true;
  glowCtx.clearRect(0, 0, glow.width, glow.height);
  glowCtx.globalAlpha = glowShare;
  glowCtx.drawImage(canvas, 0, 0, glow.width, glow.height);
  glowCtx.globalAlpha = 1;
  // The tint lands only where the glow already has light, so black stays black.
  glowCtx.globalCompositeOperation = "source-atop";
  glowCtx.fillStyle = night ? SKY.glowNight : SKY.glowDay;
  glowCtx.fillRect(0, 0, glow.width, glow.height);
  glowCtx.globalCompositeOperation = "source-over";

  const work = performance.now() - began;
  // Dev only: each frame's time and cost, for checks that the opening does not stutter.
  if (frameLog) frameLog.push({ at: now, gap, work, pick: picked - began, opening: opening ? (now - (opening.from ?? now)) / 1000 : -1, dist: cam.dist, yaw: cam.yaw });
  if (readout.hidden) return;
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
      `plots ${full} full ${light} light ${bare} bare, plants ${bed.shown[0]} full ${bed.shown[1]} light of ${bed.count} (${bed.verts} vertices kept), decorations ${decor.shown[0]} full ${decor.shown[1]} light of ${decor.count} (${decor.verts} vertices kept), animals ${herd.count}, cache ${terrain.pieces} meshes ${terrain.verts} of ${CAP_VERTS} vertices, ${terrain.tilesHeld} of ${CAP_TILES} tiles, ` +
      `at ${rig.cam.target[0].toFixed(1)} ${rig.cam.target[2].toFixed(1)}`;
    frames = workSum = workMax = projectSum = pickSum = pickMax = gapSum = gapMax = 0;
  }
}

/** The shell's root, where the composer floats over the bottom of the garden. */
const shellRoot = need<HTMLElement>("#shell");
/** The band at the bottom of the window the composer covers, in CSS px: at least this tall, at the composer's width. */
const COMPOSER_BAND = 90;

/** The cells under the composer and below it, to the window's bottom edge (spec 2.11): no animal comes to rest under it. Nothing while it is not shown. */
function composerBox(): Box | undefined {
  const el = shellRoot.querySelector<HTMLElement>(".composer");
  if (!el || !cell) return undefined;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return undefined;
  const box = canvas.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return undefined;
  const sx = canvas.width / box.width;
  const sy = canvas.height / box.height;
  const top = Math.min(r.top, box.bottom - COMPOSER_BAND) - box.top;
  return {
    c0: Math.floor(((r.left - box.left) * sx - origin.x) / cell.w),
    r0: Math.floor((top * sy - origin.y) / cell.h),
    c1: Math.ceil(((r.right - box.left) * sx - origin.x) / cell.w),
    r1: Math.ceil(((box.bottom - box.top) * sy - origin.y) / cell.h),
  };
}

/** The boxes the animals keep from resting over, from the labels the last frame placed, the limbs glinting now, and the composer. */
function avoidBoxes(): readonly Box[] {
  avoid.length = 0;
  const under = composerBox();
  if (under) avoid.push(under);
  // A label's plate takes one cell more on each side of its text.
  for (const p of labels) avoid.push({ c0: p.col - 1, r0: p.row, c1: p.col + p.cells, r1: p.row });
  if (glintAt && glintLimbs && glintLimbs.size > 0) {
    let c0 = Infinity, r0 = Infinity, c1 = -Infinity, r1 = -Infinity;
    for (const limb of shape.limbs) {
      if (!glintLimbs.has(limb.id)) continue;
      for (const n of limb.nodes) {
        const at = raster.cellOf(n.p[0], n.p[1], n.p[2]);
        if (!at) continue;
        c0 = Math.min(c0, at[0]);
        r0 = Math.min(r0, at[1]);
        c1 = Math.max(c1, at[0]);
        r1 = Math.max(r1, at[1]);
      }
    }
    if (c0 <= c1) avoid.push({ c0: c0 - 2, r0: r0 - 2, c1: c1 + 2, r1: r1 + 2 });
  }
  return avoid;
}

/** A subject's label: its name in brackets, with its hours while the pointer is on it or a click has pinned it open. */
function labelText(i: number): string {
  const s = subjects[i];
  const name = [...s.name].length > NAME_MAX ? `${[...s.name].slice(0, NAME_MAX - 1).join("")}~` : s.name;
  return i === hotLabel || i === pinnedLabel ? `[${name} ${hoursText(s.minutes)}]` : `[${name}]`;
}

/**
 * How bright a label is at a depth, 0 to 1, following its crown through the far fade (raster.ts). A crown's light falls by gone * (light + 4), so its cells
 * reach their dimmest colour about LABEL_DARK of the way in; from about a quarter of the way they thin out, keeping 1.3 * (1 - gone) of them, until none is
 * left at the end. The label dims to that colour, then fades with the share of cells kept, and is left out once it is too dim to matter.
 */
function labelLight(depth: number): number {
  const gone = (depth - rig.cam.farFrom) / rig.cam.farDepth;
  if (gone <= 0) return 1;
  const lit = gone >= LABEL_DARK ? LABEL_KEEP : 1 - ((1 - LABEL_KEEP) * gone) / LABEL_DARK;
  const k = lit * Math.min(1, 1.3 * (1 - gone));
  return k < LABEL_LEAST ? 0 : k;
}

/** A packed colour (0x00BBGGRR) scaled toward black. */
const dim = (rgb: number, k: number): number =>
  k >= 1 ? rgb : (Math.round((rgb >>> 16 & 255) * k) << 16) | (Math.round((rgb >>> 8 & 255) * k) << 8) | Math.round((rgb & 255) * k);

/** Finds each label's cell for the frame just rendered. A label shows once its bough has grown in. `share`: how much of the labels the opening shows yet. */
function placeLabels(grow: number, share = 1): void {
  const wants: Want[] = [];
  for (const anchor of shape.anchors) {
    if (grow < anchor.birth + 0.06 || share <= 0) continue;
    const at = raster.cellOf(anchor.at[0], anchor.at[1], anchor.at[2]);
    // Far off, the tree thins out to black (spec 3.4). Its labels dim with it and go when its crown has no light left, so none hangs over empty land.
    if (at && labelLight(at[2]) > 0) wants.push({ id: anchor.subject, col: at[0], row: at[1], cells: raster.cellsOf(labelText(anchor.subject)), weight: subjects[anchor.subject].points });
  }
  labels = layout(wants, raster.cols, raster.rows, heldLabels);
  drawnLabels.length = 0;
  for (const p of labels) {
    const anchor = shape.anchors.find((a) => a.subject === p.id);
    const depth = anchor ? (raster.cellOf(anchor.at[0], anchor.at[1], anchor.at[2])?.[2] ?? 0) : 0;
    const light = labelLight(depth) * share;
    drawnLabels.push({ col: p.col, row: p.row, text: labelText(p.id), rgb: dim(pack(subjectGlow(subjects[p.id].color), 1), light), light });
  }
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
  const next = treeShape({ seed, subjects, total: treeTotal() });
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
  showLand();
  // A taller tree needs the camera a little further back.
  rig.frame(bounds());
  listBranches();
  viewMoved();
  redraw();
}

/**
 * Shows the garden's base plants (spec 2.3): the store's plants (Garden.plants), in any order. A plant already shown keeps its mesh, so a new plant
 * builds one mesh; it grows in over about 1.5 s and glints, and with motion paused it simply appears.
 */
export function setPlants(list: readonly PlantIn[]): void {
  plantList = [...list];
  bed.set(plantList, paused ? undefined : performance.now());
  showLand();
  redraw();
}

/**
 * Shows the garden's decorations (spec 2.5): the ids unlocked (the store's unlocks of kind 'decor'), in any order. One already shown keeps its mesh,
 * so a new one builds itself alone; it grows in and glints as a new plant does, and with motion paused it simply appears. The animals keep off it.
 */
export function setDecor(ids: readonly string[]): void {
  decorIds = [...ids];
  decor.set(decorIds, paused ? undefined : performance.now());
  showLand();
  redraw();
}

/**
 * Shows the animals (spec 2.4): the ids unlocked (the store's unlocks of kind 'animal') and the cap on how many are out at once (the setting
 * animals.max, 0 to 5). Which come out is fixed by the garden's seed; the owl comes out only at night.
 */
export function setAnimals(unlocked: readonly string[], cap: number): void {
  herd.setAnimals(unlocked, cap);
  redraw();
}

/**
 * Shows a lucky visitor (an id of visitors.json), or none (null): what the store's Garden.visit does. With `arrive` and motion on it comes in from the
 * island's edge and glints; otherwise it is simply there, or gone.
 */
export function setVisitor(id: string | null, arrive = false): void {
  herd.setVisitor(id, arrive && !paused);
  redraw();
}

/** A session has ended (the store's stop event): the animals run off a short way and come back. With motion paused they stay where they are. */
export function celebrate(): void {
  if (paused) return;
  herd.celebrate(clock / 1000);
  redraw();
}

/** The land has grown to `total` points: new plots join it, and every plot already built is kept. */
function growLand(total: number): void {
  if (total === land) return;
  land = total;
  terrain.grow(land);
  // A decoration that had no ground under it yet (a dev flag's young garden) stands once the land reaches it, and the animals then keep off it.
  if (decor.setLand(land)) showLand();
  redraw();
}

/** A store read under way, and whether another was asked for meanwhile. Reads never overlap, and a burst of changes costs at most two. */
let reading: Promise<void> | undefined;
let readAgain = false;

/** Reads the garden from the store again and shows it: the tree regrows in place (only the parts that changed are rebuilt) and the land grows. */
function refresh(): Promise<void> {
  if (placeholder) return Promise.resolve();
  if (reading) {
    readAgain = true;
    return reading;
  }
  reading = (async () => {
    do {
      readAgain = false;
      // A garden that could not be opened is asked nothing until the recovery page has opened it. Then it is read, and it counts as seen from now.
      if (shut) {
        if ((await askRecovery()) !== null) continue;
        shut = false;
        canvas.hidden = glow.hidden = false;
        sightChanged(true);
      }
      // Counted before the read: one that began before an import ended may still hold the garden before.
      const swaps = store.imports();
      const next = await loadGarden();
      if (next) apply(next, swaps);
    } while (readAgain);
  })().finally(() => {
    reading = undefined;
  });
  return reading;
}

/**
 * Another garden stands in this one's place (an import, a restored backup, a new garden after a recovery; spec 2.11), or the first one that could be
 * read: the world is built again from its seed, and nothing of the garden before is kept, not a label, a plant, a glint or the place the view had
 * travelled to. It opens as a garden does: framed on the tree, growing in, with its own wish for motion.
 */
function replant(next: Garden): void {
  garden = next;
  if (givenSeed === null) seed = next.seed;
  subjects = storedSubjects(next);
  land = Math.max(next.totalPoints, demoLand);
  shape = treeShape({ seed, subjects, total: treeTotal() });
  glinted = shape;
  glintAt = rainFrom = 0;
  glintLimbs = ripple = press = undefined;
  treeMeshes = new TreeMeshes();
  tree = treeMeshes.build(shape, subjects.map((s) => s.color), seed);
  terrain = new Terrain(seed, land);
  bed = new PlantBed(seed);
  plantList = demoPlantCount !== null ? demoPlants(demoPlantCount) : next.plants;
  bed.set(plantList);
  decor = new DecorBed(seed);
  decor.setLand(land);
  decorIds = decorOf(next);
  decor.set(decorIds);
  herd = new Herd(seed);
  showAnimals(next);
  showVisitor(next);
  showLand();
  labels = [];
  heldLabels.clear();
  hotLabel = pinnedLabel = undefined;
  canvas.classList.remove("on-label");
  rig = openingRig();
  eye = rig.cam;
  if (cell) fitted = rig.fit(canvas.width, canvas.height, covered);
  // What was new in the garden before is not news of this one.
  freshNews = undefined;
  motionWish = next.settings.motion ?? null;
  setPaused(calm.matches || heldGrow !== null || storedPause());
  // It grows in as a garden opens, under the shell that is already there.
  play(true);
  listBranches();
  refreshSky();
  viewMoved();
  redraw();
}

/** The count of imports (store.imports) when the garden shown was read. */
let swapsShown = store.imports();

function apply(next: Garden, swaps: number): void {
  const before = garden;
  const swapped = swaps !== swapsShown;
  swapsShown = swaps;
  if (!before || replaced(before, next, swapped)) return replant(next);
  garden = next;
  // The store's plants and animals (P4): a new plant grows in, and when a session has just ended the animals run off and come back (spec 2.4).
  if (demoPlantCount === null && plantKeys(next.plants) !== plantKeys(plantList)) setPlants(next.plants);
  showAnimals(next);
  // The lucky visitor (spec 2.15): one that has come since the last read comes in from the island's edge; one that has gone is gone.
  if (askedVisitor === null && visitKey(next) !== visitShown) {
    showVisitor(next, true);
    redraw();
  }
  // The store's decorations (P7b): one earned since the last read grows in where it has always been going to stand.
  const earned = decorOf(next);
  if (earned.join("\n") !== decorIds.join("\n")) setDecor(earned);
  if (before?.openSession && !next.openSession) celebrate();
  const order = subjects.map((s) => s.key).join("\n");
  subjects = storedSubjects(next);
  // Labels are known by their place in the order, so a new subject or a new order starts them afresh.
  if (subjects.map((s) => s.key).join("\n") !== order) {
    heldLabels.clear();
    hotLabel = pinnedLabel = undefined;
  }
  growLand(Math.max(next.totalPoints, demoLand));
  regrow();
}

/** A list of plants as one string, to tell whether the store's plants changed. */
const plantKeys = (list: readonly PlantIn[]): string => list.map((p) => `${p.id}|${p.species}|${p.slot}`).join("\n");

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
  if (!cell || !drawable()) return;
  const date = new Date();
  const hour = heldHour ?? date.getHours() + date.getMinutes() / 60;
  const wasNight = night;
  night = isNight(hour);
  const next = buildSky(hour, raster.cols, raster.rows, cell.w, cell.h, fitted);
  // While paused a frame is drawn only when something changes, and most refreshes leave the sky as it was.
  const same = sky !== undefined && sameCells(sky.level, next.level) && sameCells(sky.rgb, next.rgb);
  sky = next;
  // The lanterns light at nightfall and go out at dawn, whatever the sky's cells did.
  if (!same || (night !== wasNight && decor.count > 0)) redraw();
}

const sameCells = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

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
  covered = (COMPOSER_PX + cellCss.h) * dpr;
  fitted = rig.fit(width, height, covered);
  readout.textContent = `${isle.tris + treeSum("tris")} triangles, ${isle.verts + treeSum("verts")} vertices on the island, ${raster.cols}x${raster.rows} cells, ramp ${raster.glyphs}`;
  refreshSky();
  viewMoved();
  // What's new waits for the first size: its cells of growth are counted at this window's opening camera.
  giveNews();
}

/** The shell's panels that show motion's state (the Settings panel's button and note, Replay growth), told whenever it changes. */
const motionListeners = new Set<() => void>();
function showMotion(): void {
  for (const listener of motionListeners) listener();
}

/** The shell's cards that stand clear of the tree or point at it (the what's-new card, a tour step), told once the view has come to rest somewhere new. */
const viewListeners = new Set<() => void>();
let viewTimer: ReturnType<typeof setTimeout> | undefined;
function viewMoved(): void {
  if (viewListeners.size === 0) return;
  clearTimeout(viewTimer);
  viewTimer = setTimeout(function rested() {
    // A glide is still under way: wait for where it ends. (Hidden, no frame moves it on, so nothing is waited for.)
    if (rig.gliding && drawable()) viewTimer = setTimeout(rested, VIEW_REST_MS);
    else for (const listener of [...viewListeners]) listener();
  }, VIEW_REST_MS);
}

/**
 * Where the tree is drawn in the window, as small boxes in CSS px: one for each stretch of trunk and limb, each clump of leaves and each label. A card
 * that keeps off all of them does not cover the tree. `swept`: the boxes of the whole idle drift, from one side to the other, so a card placed once
 * stays clear while the view sways.
 */
function treeBoxes(swept: boolean): Spot[] {
  const out: Spot[] = [];
  const size = cell;
  const box = canvas.getBoundingClientRect();
  if (!size || shut || box.width <= 0 || box.height <= 0) return out;
  const kx = box.width / canvas.width;
  const ky = box.height / canvas.height;
  const yaws = swept && !paused ? SWEEP.map((k) => rig.heading + DRIFT * k) : [rig.cam.yaw];
  for (const yaw of yaws) {
    const cam = { ...rig.cam, yaw };
    const view = viewOf(cam);
    const mark = (p: readonly number[], r: number): void => {
      const at = raster.cellFrom(cam, view, p[0], p[1], p[2]);
      if (!at) return;
      const x = box.left + (origin.x + at[0] * size.w) * kx;
      const y = box.top + (origin.y + at[1] * size.h) * ky;
      const half = Math.max(MARK_MIN, ((r * cam.focal) / at[2]) * kx);
      if (x + half < box.left || x - half > box.right || y + half < box.top || y - half > box.bottom) return;
      out.push({ x: x - half, y: y - half, w: 2 * half, h: 2 * half });
    };
    for (const n of shape.trunk) mark(n.p, n.r);
    for (const limb of shape.limbs) {
      for (const n of limb.nodes) mark(n.p, n.r);
      mark(limb.pad.c, limb.pad.r);
    }
    if (shape.sprout) mark(shape.sprout.c, shape.sprout.r);
    // A label stands over its anchor, about centred; where exactly is the layout's choice, so it gets a cell of slack each way.
    for (const anchor of shape.anchors) {
      const at = raster.cellFrom(cam, view, anchor.at[0], anchor.at[1], anchor.at[2]);
      if (!at) continue;
      const cells = raster.cellsOf(labelText(anchor.subject)) + 2;
      out.push({ x: box.left + (origin.x + (at[0] - cells / 2) * size.w) * kx, y: box.top + (origin.y + (Math.floor(at[1]) - 1) * size.h) * ky, w: cells * size.w * kx, h: 3 * size.h * ky });
    }
  }
  // The labels as the last frame placed them.
  for (const p of labels) out.push({ x: box.left + (origin.x + (p.col - 1) * size.w) * kx, y: box.top + (origin.y + p.row * size.h) * ky, w: (p.cells + 2) * size.w * kx, h: size.h * ky });
  return out;
}

/** The ground round the trunk's foot, where the first base plants stand (spec 2.3), as a box in the window in CSS px. Nothing while it cannot be seen. */
function footBox(): Spot | undefined {
  const size = cell;
  const box = canvas.getBoundingClientRect();
  if (!size || shut || box.width <= 0 || box.height <= 0) return undefined;
  const view = viewOf(rig.cam);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const [x, z] = [Math.cos(a) * FOOT_RING, Math.sin(a) * FOOT_RING];
    const ground = islandGround(FOOT_RING);
    for (const y of [ground, ground + FOOT_TALL]) {
      const at = raster.cellFrom(rig.cam, view, x, y, z);
      if (!at) continue;
      x0 = Math.min(x0, at[0]);
      y0 = Math.min(y0, at[1]);
      x1 = Math.max(x1, at[0]);
      y1 = Math.max(y1, at[1]);
    }
  }
  if (x0 > x1) return undefined;
  const kx = box.width / canvas.width;
  const ky = box.height / canvas.height;
  return { x: box.left + (origin.x + x0 * size.w) * kx, y: box.top + (origin.y + y0 * size.h) * ky, w: (x1 - x0) * size.w * kx, h: (y1 - y0) * size.h * ky };
}

/**
 * World units one glyph cell spans at the opening camera (the home distance, at the tree), for counting a branch's growth in cells (spec 2.11). A
 * branch runs aslant and a cell is twice as tall as it is wide, so a cell counts for the side of a square of its area. 0 before the window has a size.
 */
const cellUnits = (): number => (cell ? (Math.sqrt(cell.w * cell.h) * rig.cam.home) / rig.cam.focal : 0);

/** What was new when the garden came back into sight, kept until the shell is listening and the window has a size, then handed over once. */
const newsListeners = new Set<(news: WhatsNew) => void>();
let freshNews: WhatsNew | undefined;
function giveNews(): void {
  if (!freshNews || !cell || newsListeners.size === 0) return;
  const news = freshNews;
  freshNews = undefined;
  for (const listener of [...newsListeners]) listener(news);
}

/** Whether the garden is in sight, for "last seen" (spec 2.11): the window is up with the garden in it. */
const inSight = drawable;
/** Asks what is new as the garden comes into sight, before it marks it seen; marks it now and then while it stays, and once as it goes. */
const seen = new SeenWatch({
  ask: () => store.getWhatsNew(),
  mark: () => store.markSeen(),
  news: (news) => {
    freshNews = news;
    giveNews();
  },
});

/** The shell's parts that follow the garden frame by frame (a tour step's frame), told when the garden comes into sight or goes out of it. */
const sightListeners = new Set<(inSight: boolean) => void>();
let sightTold = inSight();
/**
 * The garden may have come into sight or gone out of it (the window shown or hidden, the web view too, a shut garden opened): "last seen" follows, and
 * the shell is told. `quiet`: it came into sight by being opened on the recovery page, which is no return from time away.
 */
function sightChanged(quiet = false): void {
  const now = inSight();
  if (!placeholder) seen.look(now, quiet);
  if (now === sightTold) return;
  sightTold = now;
  for (const listener of [...sightListeners]) listener(now);
}

/** The main window was hidden (closed to the tray) or shown ("tilth://shown"): drawing stops or starts again, and so does the garden being seen. */
function setShown(up: boolean): void {
  shown = up;
  sightChanged();
  if (!up) return;
  // A garden first shown after a hidden start plays its opening then, not unseen at login: its clock starts with the first frame drawn.
  refreshSky();
  checkClock();
  schedule();
}

/**
 * Starts the goal rain (spec 2.9): a light rain of ' over the garden for about 15 s, when the store says the day's goal is hit ("tilth://goal"), or on
 * opening with ?rain. With motion paused there is no rain.
 */
function shower(): void {
  if (paused) return;
  showers++;
  rainFrom = performance.now();
  schedule();
}

function setPaused(next: boolean): void {
  paused = next;
  // Either way the finished garden shows: a pause never restarts the opening, and ends one that plays.
  endOpening();
  // A pause is a wish for no motion, so a glide ends where it was going and the ring goes.
  rig.settle();
  ripple = undefined;
  glintAt = 0;
  glintLimbs = undefined;
  rainFrom = 0;
  bed.settle();
  decor.settle();
  herd.settle();
  showMotion();
  viewMoved();
  redraw();
}

function toggleMotion(): void {
  // The OS's wish wins: while it asks for reduced motion the button is disabled, and a stray call changes nothing.
  if (calm.matches) return;
  saveMotion(paused ? "on" : "paused");
  setPaused(!paused);
}
calm.addEventListener("change", () => setPaused(calm.matches || heldGrow !== null || storedPause()));
function replayGrowth(): void {
  // Replaying is motion, so it is offered only when motion is allowed. It is the opening again, without the wait for the shell: the seed, the
  // light, the growth and the camera drawing back to the view as it is now.
  if (paused || heldGrow !== null) return;
  play(true);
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
  const spot = pointUnder(eye, viewOf(eye), x - (raster.cols * cell.w) / 2, (raster.rows * cell.h) / 2 - y, depth);
  if (!spot) return;
  rig.travel(spot[0], spot[2], !paused);
  if (!paused) ripple = { x: spot[0], y: spot[1], z: spot[2], at: performance.now() };
  moved();
}

/** The user moved the view: draw it, and keep frames short for a moment, since more moves may follow. */
function moved(): void {
  inputAt = performance.now();
  viewMoved();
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
  moved();
});
canvas.addEventListener("pointerup", (e) => {
  if (!press || e.pointerId !== press.id) return;
  // A zoom since the press makes the last painted depth stale, so the click would land off.
  if (!press.drag && !press.zoomed && e.button === 0 && e.timeStamp - press.at <= CLICK_MS) {
    const label = labelUnder(e.clientX, e.clientY);
    if (label === undefined) travelTo(e.clientX, e.clientY);
    // A click on a label opens its Subject panel (spec 2.2). A placeholder subject has none, so its hours are pinned open instead (a touch screen has no hover).
    else if (!shell.openSubject(subjects[label]?.key ?? "")) {
      pinnedLabel = pinnedLabel === label ? undefined : label;
      redraw();
    }
  }
  press = undefined;
});
canvas.addEventListener("pointercancel", (e) => {
  if (press && e.pointerId === press.id) press = undefined;
});
function goHome(): void {
  rig.travel(0, 0, !paused);
  moved();
}
/** The tree as a garden opens with it (the tour points at it): back at the tree, and no closer than the opening distance. The turn and tilt are kept. */
function frameTree(): void {
  if (rig.cam.dist < rig.cam.home) rig.zoomTo(rig.cam.home);
  goHome();
}
/** Arrow keys as steps across the screen: right, and ahead into the view. */
const KEYS: Record<string, [right: number, ahead: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
/**
 * Whether a key belongs to the control it was pressed in: text being typed, a menu or list that moves its own focus with the arrows, or a card that keeps
 * the keys while it covers the garden (onboarding, marked data-own-keys). The small panels beside the garden do not: with focus on one, the arrows still
 * pan and Home still goes back to the tree.
 */
function keyTaken(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true;
  const at = e.target instanceof Element ? e.target : null;
  return at !== null && at.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="listbox"], [data-own-keys]') !== null;
}
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || keyTaken(e)) return;
  const step = KEYS[e.key];
  if (step) rig.pan(step[0] * rig.cam.dist * KEY_STEP, step[1] * rig.cam.dist * KEY_STEP, !paused);
  else if (e.key === "Home") rig.travel(0, 0, !paused);
  else return;
  e.preventDefault();
  moved();
});
// A trackpad's two-finger scroll comes here too, as many small steps that run on a moment after the fingers lift. A step zooms by its own size, so
// they add up to what one turn of a wheel of the same length gives.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (press) press.zoomed = true;
    rig.zoomTo(rig.cam.dist * Math.exp(e.deltaY * 0.001));
    moved();
  },
  { passive: false },
);
/**
 * A pinch on a Mac's trackpad. WebKit there sends it as gesture events of its own, each with how far the fingers have spread since it began
 * (`scale`); no other engine sends them (Chromium sends a pinch as a wheel turned with Ctrl). The view follows the fingers: twice as far apart is
 * twice as close. Their default is prevented, so the web view never magnifies the page instead.
 */
let pinchFrom: number | undefined;
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  canvas.addEventListener(type, (e) => {
    e.preventDefault();
    if (type === "gestureend") {
      pinchFrom = undefined;
      return;
    }
    if (press) press.zoomed = true;
    if (type === "gesturestart" || pinchFrom === undefined) pinchFrom = rig.cam.dist;
    const scale = (e as Event & { scale?: number }).scale;
    if (typeof scale !== "number") return;
    rig.zoomTo(pinchDist(pinchFrom, scale));
    moved();
  });
}

function start(): void {
  const observer = new ResizeObserver(([entry]) => {
    const exact = entry.devicePixelContentBoxSize?.[0];
    const dpr = window.devicePixelRatio || 1;
    wanted = {
      w: exact ? exact.inlineSize : Math.round(entry.contentRect.width * dpr),
      h: exact ? exact.blockSize : Math.round(entry.contentRect.height * dpr),
    };
    // A new size changes the framing and can bring new land into view, so a paused frame keeps the short build budget while the window is being resized.
    // The first size, at opening, is not a move: a garden opened paused should fill in at once.
    if (cell) moved();
    else redraw();
  });
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas); // WebKit has no device-pixel box; contentRect * DPR is close enough
    watchRatio();
  }
  // The sky follows the real clock. Nothing is drawn while the window is hidden; coming back catches up.
  if (heldHour === null) setInterval(refreshSky, SKY_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    refreshSky();
    // Frames stop while hidden. Coming back starts them again, whether or not the sky changed meanwhile; paused, only a frame that was owed is drawn.
    schedule();
  });
}

/**
 * WebKit's observer sees only the CSS box, which does not change when the window moves to a display with another scale, so the scale itself is watched.
 * Each query matches one ratio, so it is asked again for the new one after every change.
 */
function watchRatio(): void {
  const dpr = window.devicePixelRatio || 1;
  window.matchMedia(`(resolution: ${dpr}dppx)`).addEventListener(
    "change",
    () => {
      const next = window.devicePixelRatio || 1;
      wanted = { w: Math.round(canvas.clientWidth * next), h: Math.round(canvas.clientHeight * next) };
      moved();
      watchRatio();
    },
    { once: true },
  );
}

/** ?live: study the first subject at this many points a second, so growth can be watched without waiting for real minutes. */
function startLive(rate: number): void {
  let before = performance.now();
  setInterval(() => {
    const now = performance.now();
    const first = subjects[0];
    if (drawable() && first) {
      const gain = (rate * (now - before)) / 1000;
      first.points += gain;
      first.minutes += gain;
      // The land grows with the study, as it does from the store's ticks.
      growLand(land + gain);
      regrow();
    }
    before = now;
  }, LIVE_MS);
}

readout.hidden = !query.has("fps");
listBranches();
if (liveRate > 0) startLive(liveRate);
if (!placeholder) {
  // Each tick of the open session, and each change made through the store, shows at once.
  store.onTick(() => void refresh()).catch((e: unknown) => console.error("Tilth: ticks cannot be heard.", e));
  // The day's goal reached: the rain falls (none while motion is paused).
  store.onGoal(() => shower()).catch((e: unknown) => console.error("Tilth: the goal cannot be heard.", e));
  // A plant planted at Stop (spec 2.3) shows at once, even when the stop came from outside the window.
  store.onPlanted(() => void refresh()).catch((e: unknown) => console.error("Tilth: new plants cannot be heard.", e));
  store.onChange(() => void refresh());
}
// Leaves thin by the calendar day, the week's minutes slide with the clock, and today, its goal and the streak start again at midnight, so the garden
// and the shell (its top line, Settings' today) read the store again when its day turns over, even with the window left open and nothing studied.
// Coming back to a hidden window checks too. Every store.onChange listener hears it. A garden that is shut has no day to read.
const checkDay = dayWatch(
  () => dayOf(store.now()),
  () => {
    if (!shut) store.notify();
  },
);
/** What runs out by the clock alone: the day, and with nothing being studied a lucky visitor's stay or a stretch (lucky-rules.ts visitDue). */
function checkClock(): void {
  checkDay();
  if (!shut && garden && visitDue(garden, store.now())) store.notify();
}
setInterval(checkClock, DAY_CHECK_MS);
document.addEventListener("visibilitychange", checkClock);
// The window's life (spec 2.8): hidden to the tray it draws nothing, and the garden counts as seen only while it is in sight. The page has listened
// since it began to load; from here each event is acted on, and so is one that came while the garden was being built.
shownSaid.heard = setShown;
if (shownSaid.last !== undefined && shownSaid.last !== shown) setShown(shownSaid.last);
document.addEventListener("visibilitychange", () => sightChanged());
if (query.has("dev")) {
  // Dev only: lets a check drive sessions and skip the dev store's clock without a UI.
  (window as unknown as { __tilth: unknown }).__tilth = {
    store,
    devStore,
    /** Moves the dev store's clock on this many minutes and ticks at once. */
    skip: (minutes: number) => {
      const tick = devStore?.skip(minutes * 60_000);
      // With no session open a skip sends no tick, but the leaves may still have thinned and the day turned over: the garden and the shell read again.
      store.notify();
      return tick;
    },
    garden: {
      refresh,
      get seed() {
        return seed;
      },
      get totalPoints() {
        return land;
      },
      get plots() {
        return terrain.plots;
      },
      get subjects() {
        return subjects.map((s) => ({ ...s }));
      },
      setPlants,
      get plants() {
        return bed.count;
      },
      setAnimals,
      /** Shows this lucky visitor (or none, null) instead of the one shown; with `arrive` it comes in from the island's edge. */
      setVisitor,
      /** The lucky visitor that is out among the animals, if one is. */
      get visitor() {
        return herd.guest;
      },
      /** Shows these decorations (ids of decorations.json) instead of the ones shown, as the store's unlocks would. */
      setDecor,
      /** The decorations shown: where each stands, and whether the land has grown under it. */
      get decor() {
        return decor.places;
      },
      celebrate,
      get animals() {
        return herd.poses.map((p) => ({ ...p }));
      },
      /** Where a place in the world was drawn in the last frame, in CSS pixels from the canvas's top left. */
      screenOf: (x: number, y: number, z: number) => {
        const at = raster.cellOf(x, y, z);
        if (!at || !cell) return undefined;
        const box = canvas.getBoundingClientRect();
        return [((origin.x + at[0] * cell.w) * box.width) / canvas.width, ((origin.y + at[1] * cell.h) * box.height) / canvas.height];
      },
      /** Sends the view to a place on the ground at once, as a click there would with motion paused. */
      look: (x: number, z: number) => {
        rig.travel(x, z, false);
        moved();
      },
      get tree() {
        return { height: shape.height, wood: shape.wood, limbs: shape.limbs.length, sprout: shape.sprout !== undefined };
      },
      /** Where the tree and the ground at its foot are drawn, and a cell's span at the opening camera: what the shell's cards are placed by. */
      treeBoxes,
      footBox,
      cellUnits,
      /** Whether frames are being drawn: the window is up, in the web view's eyes too, and the garden is open. */
      get drawing() {
        return drawable();
      },
      /** Where the view rests on the ground, and the camera the last frame was drawn through (the opening's, while it plays). */
      get target() {
        return [...rig.cam.target];
      },
      get eye() {
        return { dist: eye.dist, yaw: eye.yaw, pitch: eye.pitch, home: eye.home };
      },
      /** Frames drawn so far. */
      get frames() {
        return drawnFrames;
      },
      /** Every frame drawn so far: when, the gap before it and its cost in ms, and the opening's second (-1 when none plays). */
      frameLog,
      /** The opening: where the shell stands in it ("wait", "in", "done"), and the second it has reached (-1 when none plays or it has not begun). */
      get opening() {
        return { state: openingState, second: opening?.from !== undefined ? (performance.now() - opening.from) / 1000 : -1, replay: opening?.replay ?? false };
      },
      /** Plays the opening again from the start, as a launch does. */
      replayOpening: () => play(false),
    },
  };
}
if (query.has("rain")) shower();

const host: GardenHost = {
  get paused() {
    return paused;
  },
  get calm() {
    return calm.matches;
  },
  get canReplay() {
    return !paused && heldGrow === null;
  },
  placeholder,
  recovery,
  onMotion(handler) {
    motionListeners.add(handler);
    return () => {
      motionListeners.delete(handler);
    };
  },
  toggleMotion,
  replay: replayGrowth,
  get opening() {
    return openingState;
  },
  onOpening(handler) {
    openingListeners.add(handler);
    return () => {
      openingListeners.delete(handler);
    };
  },
  skipOpening,
  home: goHome,
  frameTree,
  get inSight() {
    return inSight();
  },
  onSight(handler) {
    sightListeners.add(handler);
    return () => {
      sightListeners.delete(handler);
    };
  },
  treeBoxes,
  footBox,
  cellUnits,
  onView(handler) {
    viewListeners.add(handler);
    return () => {
      viewListeners.delete(handler);
    };
  },
  onNews(handler) {
    newsListeners.add(handler);
    giveNews();
    return () => {
      newsListeners.delete(handler);
    };
  },
};
// A garden that cannot be opened is not drawn: the recovery page stands on black until it opens.
canvas.hidden = glow.hidden = shut;
// A garden that opens plays its opening once, when it first comes into sight; the shell waits unseen from before it is mounted, so it never flashes.
// None with motion paused or reduced, over a still, or on the recovery page.
if (!shut) play(false);
// Mounted after the garden's first read, which hands the store the seed this browser kept before P2: the shell reads the store too.
const shell = mountShell(shellRoot, host);
showMotion();
// The garden is in sight from the start, unless the window opened hidden or the garden is shut: what is new is asked, then it is marked seen.
sightChanged();
// Measure glyphs only once the bundled font is ready, or the atlas would hold a fallback face.
document.fonts.load(`16px "${FONT_FAMILY}"`).then(start, start);
