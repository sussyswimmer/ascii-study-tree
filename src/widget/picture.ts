// The mini widget's picture (spec 2.8 "Widget"): the study tree alone, drawn by the garden's own renderer (raster.ts) from the garden's own tree
// (tree.ts, garden.ts TreeMeshes), framed on one subject's newest growth (widget-rules.ts).
//
// What it costs is the point of this file. A widget sits on the desktop all day, so:
// - At rest it draws nothing. A frame is drawn when the tree, the frame or the window's size changes, and then no more are asked for.
// - It moves only while study is going on (widget-rules.ts swaying): then the leaves sway, at 10 frames a second at most. A glide to another branch
//   and the glint of new growth take a second or two of frames and end. With motion paused nothing moves: the frame jumps and new growth just appears.
// - The tree is rebuilt only when what it is made from changed (treeKey), and then only the parts that changed (TreeMeshes), as in the garden.
// - No frame is drawn while the page is hidden.
// Each frame's cost is kept in `cost`, for the dev readout and the checks.

import { type Camera, FOV } from "../render/camera";
import { type Mesh, TreeMeshes } from "../render/garden";
import { Raster } from "../render/raster";
import { isNight } from "../render/sky";
import { leafDensity, newestGrowth, type TreeShape, treeShape } from "../render/tree";
import type { V3 } from "../render/vec";
import { inTreeOrder } from "../state/garden-rules";
import type { Garden } from "../state/types";
import { CELL, FONT_FAMILY, GLOW, SKY } from "../theme";
import { focusOf, frameOf, frameWait, type Glide, glideStep, standsBack, treeKey } from "./widget-rules";

// The glint on new growth, as the garden shows it (main.ts): how long, how bright, and the wood the tree must gain first, about a cell.
const GLINT_MS = 1600;
const GLINT_LIGHT = 0.9;
const GLINT_EVERY = 0.13;
/** The camera looks a little down on the branch, as the garden's does. */
const PITCH = 0.16;
/** Light dims with depth from this far in front of the place looked at, and is down by half this much further on: what stands behind falls back. */
const HAZE_FROM = 0.5;
const HAZE_DEPTH = 5;
/** What stands nearer the eye than this far in front of the place looked at is left out, so a limb between the eye and the branch never covers it. */
const NEAR_ROOM = 3;
/** The share of their light the branches not looked at keep. */
const BACK_LIGHT = 0.4;
/** A frame's time never moves the wind or a glide on by more than this, in ms: a late frame is not motion to catch up on. */
const STEP_MAX = 250;

export interface Motion {
  /** Pause motion, or the system asking for reduced motion: nothing moves. */
  paused: boolean;
  /** Study is going on: the leaves sway. */
  sway: boolean;
}

/** What the picture has cost since it started. */
export interface Cost {
  /** Frames drawn. */
  frames: number;
  /** Time spent drawing them, and the longest and the last, in ms. */
  ms: number;
  worst: number;
  last: number;
  /** Times the tree's shape was worked out again, and the time that and its meshes took, in ms. */
  builds: number;
  buildMs: number;
  /** Vertices and triangles the last frame projected, and the cells it filled. */
  verts: number;
  tris: number;
  filled: number;
  cols: number;
  rows: number;
}

export class Picture {
  readonly cost: Cost = { frames: 0, ms: 0, worst: 0, last: 0, builds: 0, buildMs: 0, verts: 0, tris: 0, filled: 0, cols: 0, rows: 0 };
  private readonly raster = new Raster();
  private readonly parts = new TreeMeshes();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly glowCtx: CanvasRenderingContext2D;
  private readonly cam: Camera = { yaw: 0, pitch: PITCH, dist: 1, target: [0, 0, 0], focal: 1, halfW: 1, halfH: 1, home: 1, hazeFrom: HAZE_FROM, hazeDepth: HAZE_DEPTH, farFrom: 1e6, farDepth: 1, near: 1 };
  private tree: Mesh[] = [];
  /** Subjects in the tree last built. */
  private count = 0;
  private shape: TreeShape | undefined;
  /** The shape whose growth was last shown with a glint, and the seed it was grown from. */
  private glinted: TreeShape | undefined;
  private seed: number | undefined;
  private key = "";
  /** The place in the tree the frame follows. */
  private focus: V3 = [0, 0, 0];
  /** Where the frame is, how fast it moves, and where it is going. `placed` is false until it has been put somewhere. */
  private readonly at: Glide = [0, 0, 0, 1];
  private readonly speed: Glide = [0, 0, 0, 0];
  private readonly goal: Glide = [0, 0, 0, 1];
  private placed = false;
  private arrived = true;
  private motion: Motion = { paused: true, sway: false };
  /** Motion shown so far, in ms: the wind's clock. It stands still while nothing sways, so the leaves take up where they left off. */
  private clock = 0;
  private glintAt = 0;
  private glintLimbs: ReadonlySet<number> | undefined;
  private night = false;
  private cell: { w: number; h: number } | undefined;
  private origin = { x: 0, y: 0 };
  /** The latest size the observer reported, applied by the next frame. */
  private wanted: { w: number; h: number } | undefined;
  private timer = 0;
  private raf = 0;
  /** When the last frame was drawn. */
  private last = -Infinity;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly glow: HTMLCanvasElement,
  ) {
    const pen = (target: HTMLCanvasElement): CanvasRenderingContext2D => {
      const made = target.getContext("2d");
      if (!made) throw new Error("2D canvas is not available");
      return made;
    };
    this.ctx = pen(canvas);
    this.glowCtx = pen(glow);
  }

  /** Starts watching the canvas's size, once the bundled font can be measured. Until then nothing is drawn. */
  start(): void {
    const begin = (): void => {
      const observer = new ResizeObserver(([entry]) => {
        const exact = entry.devicePixelContentBoxSize?.[0];
        const dpr = window.devicePixelRatio || 1;
        this.wanted = {
          w: exact ? exact.inlineSize : Math.round(entry.contentRect.width * dpr),
          h: exact ? exact.blockSize : Math.round(entry.contentRect.height * dpr),
        };
        this.ask();
      });
      try {
        observer.observe(this.canvas, { box: "device-pixel-content-box" });
      } catch {
        observer.observe(this.canvas); // WebKit has no device-pixel box; contentRect * DPR is close enough
        this.watchRatio();
      }
      // Frames stop while the page is hidden. Coming back draws one if one is owed.
      document.addEventListener("visibilitychange", () => this.ask());
    };
    document.fonts.load(`16px "${FONT_FAMILY}"`).then(begin, begin);
  }

  /** WebKit's observer sees only the CSS box, which a move to a display of another scale leaves alone, so the scale itself is watched (as main.ts does). */
  private watchRatio(): void {
    const dpr = window.devicePixelRatio || 1;
    window.matchMedia(`(resolution: ${dpr}dppx)`).addEventListener(
      "change",
      () => {
        const next = window.devicePixelRatio || 1;
        this.wanted = { w: Math.round(this.canvas.clientWidth * next), h: Math.round(this.canvas.clientHeight * next) };
        this.ask();
        this.watchRatio();
      },
      { once: true },
    );
  }

  /**
   * Shows a garden's tree, framed on the newest growth of the subject with this id (none: the tree's tip). No garden clears the picture. The tree is
   * worked out again only when what it is made from changed. New growth glints once and the frame glides to a new place; with motion paused the growth
   * just appears and the frame jumps. Another garden (its seed differs: an import, a recovery) is shown afresh, with neither.
   */
  show(garden: Garden | undefined, watch: string | undefined, motion: Motion): void {
    const was = this.motion;
    this.motion = motion;
    if (motion.paused) {
      this.glintAt = 0;
      this.glintLimbs = undefined;
    }
    if (!garden) {
      if (this.shape) {
        this.shape = this.glinted = undefined;
        this.seed = undefined;
        this.key = "";
        this.tree = [];
        this.placed = false;
        this.ask();
      }
      return;
    }
    const subjects = inTreeOrder(garden.sections, garden.subjects).map((s) => ({ key: s.id, points: s.points, leaf: leafDensity(s.week), color: s.color }));
    const key = treeKey(garden.seed, garden.totalPoints, subjects);
    let changed = was.paused !== motion.paused || was.sway !== motion.sway;
    if (key !== this.key || !this.shape) {
      const began = performance.now();
      const fresh = this.seed !== garden.seed;
      const next = treeShape({ seed: garden.seed, subjects, total: garden.totalPoints });
      const before = fresh ? undefined : this.glinted;
      if (!before) {
        this.glinted = next;
        this.glintLimbs = undefined;
        this.glintAt = 0;
        this.placed = false;
      } else if (next.wood - before.wood >= GLINT_EVERY || next.limbs.length !== before.limbs.length) {
        this.glintLimbs = motion.paused ? undefined : newestGrowth(before, next);
        this.glinted = next;
        this.glintAt = this.glintLimbs && this.glintLimbs.size > 0 ? performance.now() : 0;
      } else if (!this.glintAt || performance.now() - this.glintAt >= GLINT_MS) {
        this.glintLimbs = undefined;
      }
      this.seed = garden.seed;
      this.key = key;
      this.shape = next;
      // A rebuild while a glint is still fading keeps its marks: limb ids never change, so the same limbs go on glinting to the end.
      this.tree = this.parts.build(next, subjects.map((s) => s.color), garden.seed, this.glintLimbs);
      this.count = subjects.length;
      this.cost.builds++;
      this.cost.buildMs += performance.now() - began;
      changed = true;
    }
    const index = watch === undefined ? -1 : subjects.findIndex((s) => s.key === watch);
    // The branch looked at keeps its light; the others stand back, so it reads as one branch among them. With none to look at (no subject, or one
    // with no branch yet), all keep theirs.
    const hasBranch = index >= 0 && this.parts.meshOf(index) !== undefined;
    for (let k = 0; k < this.count; k++) {
      const mesh = this.parts.meshOf(k);
      if (!mesh) continue;
      const dim = standsBack(k, index, hasBranch) ? BACK_LIGHT : undefined;
      if (mesh.dim !== dim) {
        mesh.dim = dim;
        changed = true;
      }
    }
    const focus = focusOf(this.shape, index < 0 ? undefined : index, subjects.length);
    if (focus[0] !== this.focus[0] || focus[1] !== this.focus[1] || focus[2] !== this.focus[2]) changed = true;
    this.focus = focus;
    if (this.aim()) changed = true;
    if (changed) this.ask();
  }

  /** Points the frame's goal at the place it follows, for the picture's shape as it is now. Returns whether the goal moved. */
  private aim(): boolean {
    if (!this.shape) return false;
    const { cols, rows } = this.raster;
    const aspect = this.cell && rows > 0 ? (cols * this.cell.w) / (rows * this.cell.h) : this.canvas.clientHeight > 0 ? this.canvas.clientWidth / this.canvas.clientHeight : 1;
    const frame = frameOf(this.shape, this.focus, aspect);
    const next: Glide = [frame.at[0], frame.at[1], frame.at[2], frame.tall];
    const moved = next.some((v, k) => v !== this.goal[k]);
    for (let k = 0; k < 4; k++) this.goal[k] = next[k];
    if (!this.placed) {
      // The first sight of a garden starts where it is going.
      for (let k = 0; k < 4; k++) {
        this.at[k] = next[k];
        this.speed[k] = 0;
      }
      this.placed = true;
      this.arrived = true;
      return true;
    }
    if (moved) this.arrived = false;
    return moved;
  }

  /** Asks for a frame: a tenth of a second after the last one, or at once after a still spell. Nothing while the page is hidden. */
  private ask(): void {
    if (this.timer !== 0 || this.raf !== 0 || document.hidden) return;
    const paint = (): void => {
      this.timer = 0;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.draw(performance.now());
      });
    };
    const wait = frameWait(this.last, performance.now());
    if (wait <= 0) paint();
    else this.timer = window.setTimeout(paint, wait);
  }

  /** Sizes the grid for the canvas, in device pixels, as the garden does: whole device pixels a cell, so glyphs stay crisp at any scale. */
  private resize(width: number, height: number): void {
    if (width < 1 || height < 1) return;
    const { canvas, glow, raster } = this;
    canvas.width = width;
    canvas.height = height;
    glow.width = Math.max(1, width >> 2);
    glow.height = Math.max(1, height >> 2);
    const reported = window.devicePixelRatio || 1;
    const measured = canvas.clientWidth > 0 ? width / canvas.clientWidth : reported;
    const dpr = Math.abs(measured - reported) <= reported * 0.05 ? reported : measured;
    this.cell = { w: Math.max(1, Math.round(CELL.w * dpr)), h: Math.max(1, Math.round(CELL.h * dpr)) };
    raster.resize(width, height, this.cell.w, this.cell.h, FONT_FAMILY);
    this.origin = { x: (width - raster.cols * this.cell.w) >> 1, y: (height - raster.rows * this.cell.h) >> 1 };
    this.cam.halfW = width / 2;
    this.cam.halfH = height / 2;
    // A new shape of picture is not a move to glide through.
    this.placed = false;
    this.aim();
  }

  private draw(now: number): void {
    if (document.hidden) return;
    if (this.wanted) {
      this.resize(this.wanted.w, this.wanted.h);
      this.wanted = undefined;
    }
    const { cell, raster, cam, motion } = this;
    if (!cell) return;
    const gap = Math.min(STEP_MAX, Math.max(0, now - this.last));
    this.last = now;
    const began = now;
    const moving = motion.sway && !motion.paused;
    if (moving) this.clock += gap;
    if (!this.arrived) {
      if (motion.paused) {
        for (let k = 0; k < 4; k++) {
          this.at[k] = this.goal[k];
          this.speed[k] = 0;
        }
        this.arrived = true;
      } else this.arrived = glideStep(this.at, this.speed, this.goal, gap);
    }
    const glintAge = this.glintAt ? Math.max(0, (now - this.glintAt) / GLINT_MS) : 1;
    if (glintAge >= 1) this.glintAt = 0;

    // The frame's height in the world fills the grid's height: the eye stands back as far as that takes.
    const half = Math.tan(FOV / 2);
    cam.target[0] = this.at[0];
    cam.target[1] = this.at[1];
    cam.target[2] = this.at[2];
    cam.dist = cam.home = this.at[3] / (2 * half);
    cam.focal = (raster.rows * cell.h) / (2 * half);
    cam.near = Math.max(1, cam.dist - NEAR_ROOM);
    raster.render(cam, 1, this.clock / 1000, this.tree, this.glintAt ? GLINT_LIGHT * (1 - glintAge) ** 2 : 0);
    raster.paint(this.ctx, this.origin.x, this.origin.y);
    // The garden's glow: a soft quarter-size copy under the glyphs, tinted warm by day and cool by night, only where it already has light.
    const date = new Date();
    this.night = isNight(date.getHours() + date.getMinutes() / 60);
    const { glow, glowCtx } = this;
    glowCtx.clearRect(0, 0, glow.width, glow.height);
    glowCtx.globalAlpha = GLOW;
    glowCtx.drawImage(this.canvas, 0, 0, glow.width, glow.height);
    glowCtx.globalAlpha = 1;
    glowCtx.globalCompositeOperation = "source-atop";
    glowCtx.fillStyle = this.night ? SKY.glowNight : SKY.glowDay;
    glowCtx.fillRect(0, 0, glow.width, glow.height);
    glowCtx.globalCompositeOperation = "source-over";

    const { cost } = this;
    cost.last = performance.now() - began;
    cost.frames++;
    cost.ms += cost.last;
    cost.worst = Math.max(cost.worst, cost.last);
    cost.verts = raster.verts;
    cost.tris = raster.tris;
    cost.filled = raster.filled;
    cost.cols = raster.cols;
    cost.rows = raster.rows;
    // Swaying leaves, a glide and a glint each need the next frame. Nothing else does.
    if (moving || !this.arrived || this.glintAt) this.ask();
  }

  /** Draws once more if the glow's tint is for the wrong half of the day: the still picture is otherwise never drawn again. */
  checkHour(): void {
    const date = new Date();
    if (this.shape && isNight(date.getHours() + date.getMinutes() / 60) !== this.night) this.ask();
  }

  /** Where the frame is now and where it is going, for the checks. */
  get frame(): { at: Glide; goal: Glide; arrived: boolean } {
    return { at: [...this.at], goal: [...this.goal], arrived: this.arrived };
  }

  /** The cell a place in the world was drawn in by the last frame, for the checks. */
  cellOf(x: number, y: number, z: number): [col: number, row: number, depth: number] | undefined {
    return this.raster.cellOf(x, y, z);
  }

  /** The place the frame follows, for the checks. */
  get follows(): V3 {
    return [...this.focus];
  }
}
