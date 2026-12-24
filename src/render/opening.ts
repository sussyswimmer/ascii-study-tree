// The opening: what a garden shows in its first seconds in sight. Black; one small seed of light falls and lands where the tree stands; its light
// runs out over the island in a ring and the ground wakes from the middle outward; the tree rises from its foot, trunk, boughs, then leaves, while
// the camera, which began low and close, draws back to the opening view; the name and a greeting stand for a moment and go; then the rail, the top
// line and the composer arrive, one after the other.
// Pure: from the seconds since it began and the tree's size, everything a frame needs. No clock, no randomness, no DOM. main.ts plays it, and
// `npm run check:opening` holds it to its word: dark at the start, exactly the ordinary view and full growth at the end, no jump between frames,
// over on time, and a skip that settles from any moment.

/** When the seed of light comes into sight at the top of the window, and when it lands at the tree's foot. Seconds from the start, as all times here. */
export const SEED_FROM = 0.1;
export const LAND = 0.8;
/** How long the seed's glow stays at the foot after it has landed. */
export const SEED_GLOW = 0.3;
/** The seed falls a little faster as it goes: its way down as this power of its time. */
const FALL_POWER = 1.7;

/**
 * The wake: a sphere of light spreading from the foot of the tree, outside which nothing is drawn yet. Its radius is WAKE_A * (e^(s / WAKE_TAU) - 1)
 * at s seconds after the landing: about 6 units a second at first, across the island (5.3) in 0.55 s, and ever faster over the land beyond, so the
 * furthest ground an old garden's camera shows (about 160 units off) is lit 2.3 s after the landing. Past WAKE_ALL there is no wake any more.
 */
export const WAKE_A = 3.53;
export const WAKE_TAU = 0.6;
export const WAKE_ALL = 260;
/** The wake's bright front fades over this long from the landing. */
const CREST_FOR = 1.5;

/** The land's grow value (the births of garden.ts) as the seed lands: the island and its grass stand ready under the dark. It is 1 by GROWN. */
export const LAND_GROW_0 = 0.14;
export const GROWN = 3.5;
/** The tree starts to rise from its foot just after the landing, and takes TREE_LEAST seconds as a sprout, TREE_MOST full grown. */
export const TREE_FROM = LAND + 0.06;
const TREE_LEAST = 1.0;
const TREE_MOST = 2.45;
/** A full-grown trunk, in world units (tree.ts H_max). */
const TREE_TALL = 10;

/** The camera begins at this share of the opening distance, turned and tilted by these radians from the opening view, and is back there by CAM_TO. */
export const CAM_ZOOM_0 = 0.52;
export const CAM_YAW_0 = -0.3;
export const CAM_PITCH_0 = -0.07;
export const CAM_FROM = 0.7;
export const CAM_TO = 3.45;

/** The sky comes out between these times: its stars or the sun's disc, cell by cell. */
const SKY_FROM = 1.3;
const SKY_TO = 2.9;

/** The name and the greeting fade in from TITLE_IN over TITLE_FADE, and out from TITLE_OUT. */
export const TITLE_IN = 2.05;
export const TITLE_OUT = 3.2;
const TITLE_FADE = 0.45;
/** The branches' names come with the shell. */
const LABELS_FROM = 3.3;
const LABELS_FOR = 0.5;

/** When the rail arrives, how much later the top line and then the composer follow, and how long each takes to fade in. */
export const SHELL_AT = 3.5;
export const SHELL_STEP = 0.13;
export const SHELL_FADE = 0.42;
/** The opening is over: everything has arrived. Never past 5 s. */
export const END = SHELL_AT + 2 * SHELL_STEP + SHELL_FADE;

/** A replay has no shell to wait for: it is over when the land has grown, the light has run out and the branches' names are back. */
export const REPLAY_END = Math.max(GROWN, CAM_TO, SKY_TO, LABELS_FROM + LABELS_FOR, LAND + WAKE_TAU * Math.log1p(WAKE_ALL / WAKE_A));

/** A skipped opening settles within this long. */
export const SKIP = 0.2;

export interface OpeningIn {
  /** The study tree's height in world units: 0.45 as a sprout, 10 full grown. */
  height: number;
  /** The grow value by which the whole tree has grown in (the last birth of its meshes with its span), 0 to 1. */
  full: number;
}

export interface OpeningOpts {
  /** The second at which a key, a click or the wheel ended it: from then everything settles within SKIP. */
  skipAt?: number;
  /** Growth and camera alone (Replay growth, another garden put in this one's place): the shell stays as it is, and no name or greeting shows. */
  replay?: boolean;
}

export interface OpeningFrame {
  /** Nothing is left to play: every value is at rest. */
  done: boolean;
  /** The garden's grow value for this frame, 0 to 1: the island, the land and what stands on them. */
  grow: number;
  /** The study tree's own grow value. */
  tree: number;
  /** The wake's radius from the tree's foot, in world units: nothing further out is drawn. Infinity when everything is lit. */
  wake: number;
  /** How bright the wake's front is, 0 to 1. */
  crest: number;
  /** Share of the sky that has come out, 0 to 1. */
  sky: number;
  /** The seed of light: how far it has fallen, 0 at the window's top to 1 at the tree's foot, and how bright it is. Nothing when there is none. */
  seed: { fall: number; light: number } | undefined;
  /** The camera against the ordinary view: its distance as a share of it, and radians added to its turn and tilt. 1, 0 and 0 at the end. */
  zoom: number;
  yaw: number;
  pitch: number;
  /** How much of the name and greeting shows, 0 to 1. */
  title: number;
  /** How much of the branches' names shows, 0 to 1. */
  labels: number;
  /** Whether the shell has arrived: from then it can be seen and used, though it may still be fading in. */
  shell: boolean;
  /** How much of each part of the shell shows, 0 to 1. */
  rail: number;
  top: number;
  composer: number;
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Eases in and out: no speed at either end. */
const smooth = (x: number): number => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};
/** The same with no acceleration at either end, for the camera: a move that starts and ends unnoticed. */
const smoother = (x: number): number => {
  const k = clamp01(x);
  return k * k * k * (k * (k * 6 - 15) + 10);
};
const mix = (a: number, b: number, k: number): number => a + (b - a) * k;

/** How long the tree takes to rise: longer the taller it is. */
export const treeSeconds = (height: number): number => mix(TREE_LEAST, TREE_MOST, Math.sqrt(clamp01(height / TREE_TALL)));

/** The wake's radius at a time, 0 before the landing; and the second at which it reaches a distance. */
export function wakeAt(t: number): number {
  if (!(t > LAND)) return 0;
  const r = WAKE_A * Math.expm1((t - LAND) / WAKE_TAU);
  return r >= WAKE_ALL ? Infinity : r;
}
export const wakeReaches = (distance: number): number => LAND + WAKE_TAU * Math.log1p(Math.max(0, distance) / WAKE_A);
/** When the wake is over: everything is lit. */
export const WAKE_END = wakeReaches(WAKE_ALL);

/** The greeting for an hour of the day, 0 to 24: morning from 5, afternoon from 12, evening from 18 and through the night. */
export function greetingAt(hour: number): string {
  const h = Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 12;
  return h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 18 ? "Good afternoon" : "Good evening";
}

/** The frame at rest: what every opening ends on, and what a garden shows that plays none. */
export const REST: OpeningFrame = Object.freeze({
  done: true,
  grow: 1,
  tree: 1,
  wake: Infinity,
  crest: 0,
  sky: 1,
  seed: undefined,
  zoom: 1,
  yaw: 0,
  pitch: 0,
  title: 0,
  labels: 1,
  shell: true,
  rail: 1,
  top: 1,
  composer: 1,
});

/** The opening as it plays untouched, at t seconds. */
function played(t: number, size: OpeningIn, replay: boolean): OpeningFrame {
  const s = t - LAND;
  const full = Math.min(1, Math.max(0.05, size.full));
  // The tree rises to its last birth over its own time, then idles on to 1 by GROWN, where nothing of it is left to be born.
  const risen = TREE_FROM + treeSeconds(size.height);
  const rise = (t - TREE_FROM) / (risen - TREE_FROM);
  const tree = rise <= 0 ? 0 : rise < 1 ? full * (1 - (1 - rise) ** 1.6) : mix(full, 1, clamp01((t - risen) / (GROWN - risen)));
  const back = smoother((t - CAM_FROM) / (CAM_TO - CAM_FROM));
  const falling = t >= SEED_FROM && t < LAND + SEED_GLOW;
  const fell = clamp01((t - SEED_FROM) / (LAND - SEED_FROM));
  const end = replay ? REPLAY_END : END;
  return {
    done: t >= end,
    grow: s <= 0 ? LAND_GROW_0 : Math.min(1, mix(LAND_GROW_0, 1, (s / (GROWN - LAND)) ** 0.9)),
    tree,
    wake: wakeAt(t),
    crest: s <= 0 ? 0 : clamp01(1 - s / CREST_FOR),
    sky: smooth((t - SKY_FROM) / (SKY_TO - SKY_FROM)),
    seed: falling ? { fall: fell ** FALL_POWER, light: s < 0 ? smooth((t - SEED_FROM) / 0.15) : 1 - smooth(s / SEED_GLOW) } : undefined,
    zoom: mix(CAM_ZOOM_0, 1, back),
    yaw: mix(CAM_YAW_0, 0, back),
    pitch: mix(CAM_PITCH_0, 0, back),
    title: replay ? 0 : smooth((t - TITLE_IN) / TITLE_FADE) * (1 - smooth((t - TITLE_OUT) / TITLE_FADE)),
    labels: smooth((t - LABELS_FROM) / LABELS_FOR),
    shell: replay || t >= SHELL_AT,
    rail: replay ? 1 : smooth((t - SHELL_AT) / SHELL_FADE),
    top: replay ? 1 : smooth((t - SHELL_AT - SHELL_STEP) / SHELL_FADE),
    composer: replay ? 1 : smooth((t - SHELL_AT - 2 * SHELL_STEP) / SHELL_FADE),
  };
}

/**
 * The opening at t seconds since it began. Before 0 it is as at 0: dark. With `skipAt`, everything settles from where it was at that second to rest
 * within SKIP: the light runs out to the far land, the tree and the ground finish growing, the camera eases back, the name goes, and the shell is
 * there to use at once.
 */
export function openingAt(t: number, size: OpeningIn, opts: OpeningOpts = {}): OpeningFrame {
  const replay = opts.replay === true;
  // A time that is no number counts as the start.
  const now = t > 0 ? t : 0;
  const skipAt = opts.skipAt === undefined ? undefined : opts.skipAt > 0 ? opts.skipAt : 0;
  if (skipAt === undefined || now <= skipAt) {
    const frame = played(now, size, replay);
    return frame.done ? REST : frame;
  }
  const from = played(skipAt, size, replay);
  if (from.done || now >= skipAt + SKIP) return REST;
  const k = (now - skipAt) / SKIP;
  const ease = smooth(k);
  // The light keeps running out, only much faster: its time is moved on to the wake's end.
  const wake = wakeAt(mix(Math.max(skipAt, LAND), WAKE_END, ease));
  return {
    done: false,
    grow: mix(from.grow, 1, ease),
    tree: mix(from.tree, 1, ease),
    wake,
    crest: from.crest * (1 - ease),
    sky: mix(from.sky, 1, ease),
    seed: from.seed && from.seed.light * (1 - ease) > 0 ? { fall: from.seed.fall, light: from.seed.light * (1 - ease) } : undefined,
    zoom: mix(from.zoom, 1, ease),
    yaw: mix(from.yaw, 0, ease),
    pitch: mix(from.pitch, 0, ease),
    title: from.title * (1 - ease),
    labels: mix(from.labels, 1, ease),
    shell: true,
    rail: mix(from.rail, 1, ease),
    top: mix(from.top, 1, ease),
    composer: mix(from.composer, 1, ease),
  };
}

/** One cell of the seed of light: its place on the grid, its glyph, and its light, 0 to 1. */
export interface SeedCell {
  col: number;
  row: number;
  glyph: string;
  light: number;
}

/** The seed's glyphs, the core first, then its tail from the nearest cell up. */
const SEED_CORE = "@";
const SEED_TAIL = "|!:'.";
/** Rows of tail at the seed's fastest. */
const TAIL_ROWS = 14;
/** While it falls the core has a glowing cell to each side, so the seed is a drop three cells wide and is seen at a glance on a black window. */
const SEED_HEAD: readonly (readonly [dc: number, glyph: string, light: number])[] = [
  [-1, "(", 0.7],
  [1, ")", 0.7],
];
/** Landed, the light opens into the mark: three strokes of a sprout over the seed, as the tree starts to rise there. */
const SEED_SIDES: readonly (readonly [dc: number, dr: number, glyph: string, light: number])[] = [
  [-1, 0, "-", 0.6],
  [1, 0, "-", 0.6],
  [0, 1, "|", 0.8],
  [-1, 1, "\\", 0.55],
  [1, 1, "/", 0.55],
];

/**
 * The seed of light on the glyph grid: a bright drop three cells wide with a tail above it while it falls, from the top row to the cell of the
 * tree's foot (`footCol`, `footRow`, where the frame's camera draws it). Landed, the core stays at the foot and dims under a small sprout of
 * light. Cells outside the grid are left out.
 */
export function seedCells(seed: { fall: number; light: number } | undefined, footCol: number, footRow: number, cols: number, rows: number): SeedCell[] {
  const out: SeedCell[] = [];
  if (!seed || !(seed.light > 0) || !Number.isFinite(footCol) || !Number.isFinite(footRow)) return out;
  const col = Math.round(footCol);
  // It comes in from just above the top row.
  const row = Math.round(mix(-1, footRow, clamp01(seed.fall)));
  const put = (c: number, r: number, glyph: string, light: number): void => {
    if (c >= 0 && c < cols && r >= 0 && r < rows && light > 0.02) out.push({ col: c, row: r, glyph, light: Math.min(1, light) });
  };
  put(col, row, SEED_CORE, seed.light);
  const landed = seed.fall >= 1;
  if (landed) {
    for (const [dc, dr, glyph, light] of SEED_SIDES) put(col + dc, row - dr, glyph, light * seed.light);
    return out;
  }
  // The head is in sight only with its core: never a side alone above the top row.
  if (row >= 0) for (const [dc, glyph, light] of SEED_HEAD) put(col + dc, row, glyph, light * seed.light);
  // The tail is as long as the seed is fast: its speed is the slope of its fall.
  const speed = FALL_POWER * clamp01(seed.fall) ** (1 - 1 / FALL_POWER);
  const tail = Math.max(2, Math.round((TAIL_ROWS * speed) / FALL_POWER));
  for (let k = 1; k <= tail; k++) {
    const glyph = SEED_TAIL[Math.min(SEED_TAIL.length - 1, Math.floor(((k - 1) / tail) * SEED_TAIL.length))];
    put(col, row - k, glyph, seed.light * (1 - k / (tail + 1)) ** 0.6);
  }
  return out;
}
