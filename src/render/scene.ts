// Layout of the garden: header, sky, tree, base plants, one animal, dock.
// P0 draws a static scene from placeholder data. tree.ts replaces the tree builder in P3.

import demo from "../../assets/catalog/demo.json";
import { INK, mix, PAPER, subjectColor } from "../theme";
import type { Grid } from "./grid";
import { SPRITES, stamp } from "./sprites";

/** Every placeholder value on screen comes from this one file. Nothing in src names a subject. */
const DEMO = demo;

const DOCK = ["Start focus", "Subjects", "Stats", "Collection", "Inbox"];
const LEAF_GLYPHS = "&&&&&&&@@%%*";
const SPROUT_EVERY = 6;
// Half-widths of a leaf mound, top row first.
const TIP_MOUND = [2, 3, 4, 3];
const SPROUT_MOUND = [1, 2];

/** Small seeded generator (mulberry32): the same seed always draws the same scene. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const hoursMinutes = (min: number): string => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;

/** Rebuilds every layer for this moment. Returns whether the sky is in its night state. */
export function drawScene(grid: Grid, now: Date): { night: boolean } {
  grid.clear();
  const hour = now.getHours() + now.getMinutes() / 60;
  const night = hour < 6 || hour >= 18;
  const groundY = grid.rows - 4;
  const cx = grid.cols >> 1;
  header(grid, now);
  const skyBody = sky(grid, hour, night);
  for (let x = 1; x < grid.cols - 1; x++) grid.put("ground", x, groundY, "~", INK.faint);
  tree(grid, cx, groundY, 4, skyBody);
  base(grid, cx, groundY);
  dock(grid, grid.rows - 2);
  return { night };
}

function header(grid: Grid, now: Date): void {
  grid.text("labels", 2, 1, "T I L T H", INK.strong);
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const parts: [string, string][] = [
    [`${now.toLocaleDateString("en", { weekday: "short" })} ${time}`, INK.strong],
    ["   streak ", INK.soft],
    [String(DEMO.streakDays), INK.strong],
    [`   ${hoursMinutes(DEMO.focusedMin)}`, INK.strong],
    [` / ${hoursMinutes(DEMO.goalMin)}`, INK.soft],
  ];
  let x = grid.cols - 2 - parts.reduce((sum, [text]) => sum + text.length, 0);
  for (const [text, fg] of parts) {
    grid.text("labels", x, 1, text, fg);
    x += text.length;
  }
}

/** Draws the sky. Returns the sun or moon's cells plus a 1-cell margin, which the tree keeps clear. */
function sky(grid: Grid, hour: number, night: boolean): Rect {
  // The sun crosses from 06:00 to 18:00, the moon from 18:00 to 06:00, highest at the middle.
  const across = ((hour - (night ? 18 : 6) + 24) % 24) / 12;
  const body = SPRITES[night ? "decor/moon" : "decor/sun"];
  const x = 6 + Math.round(across * (grid.cols - 12)) - (body.w >> 1);
  const y = 3 + Math.round((1 - Math.sin(across * Math.PI)) * 2);
  stamp(grid, "sky", body, x, y, INK.soft);
  const keepClear = { x0: x - 1, y0: y - 1, x1: x + body.w, y1: y + body.h };
  if (!night) return keepClear;
  const rand = rng(DEMO.treeSeed + 2);
  for (let i = 0; i < grid.cols / 5; i++) {
    const bright = rand() < 0.3;
    const sx = 2 + Math.floor(rand() * (grid.cols - 4));
    const sy = 3 + Math.floor(rand() * 6);
    if (Math.abs(sx - x) < 4 && Math.abs(sy - y) < 2) continue; // leave the moon some room
    grid.put("sky", sx, sy, bright ? "*" : ".", bright ? INK.soft : INK.faint);
  }
  return keepClear;
}

/** Inclusive cell rectangle. */
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Leaves to place once all the wood is down. halves lists half-widths, top row first; y is the bottom row. */
interface Mound {
  x: number;
  y: number;
  halves: number[];
  subject: number;
}

interface Canopy {
  grid: Grid;
  rand: () => number;
  /** Which subject holds each bough or leaf cell, so canopies can keep clear of each other. */
  owner: Map<number, number>;
  /** The sun or moon and its margin: no wood or leaf goes here, so the tree never covers the sky body. */
  reserved: Rect;
}

function claim(c: Canopy, x: number, y: number, ch: string, fg: string, subject: number): void {
  const r = c.reserved;
  if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return;
  c.grid.put("tree", x, y, ch, fg);
  c.owner.set(y * c.grid.cols + x, subject);
}

/** True when another subject's wood or leaf is on this cell or touching it. */
function crowded(c: Canopy, x: number, y: number, subject: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const held = c.owner.get((y + dy) * c.grid.cols + x + dx);
      if (held !== undefined && held !== subject) return true;
    }
  }
  return false;
}

/**
 * Lays the wood of one bough outward from a cell corner. Strokes run corner to corner so they
 * join up; the glyph follows the angle. Returns the leaf mounds the bough wants, tip last.
 */
function bough(
  c: Canopy,
  corner: { x: number; y: number },
  side: number,
  length: number,
  rises: number,
  subject: number,
): Mound[] {
  const wood = mix(subjectColor(subject), INK.strong, 0.2);
  // Rises come early and thin out, so the bough arcs out of the trunk and then levels off.
  const riseAt = new Set<number>();
  for (let k = 0; k < rises; k++) {
    const wobble = k ? Math.floor(c.rand() * 3) - 1 : 0;
    riseAt.add(Math.round((length - 1) * (k / rises) ** 1.5) + wobble);
  }
  const mounds: Mound[] = [];
  let { x, y } = corner;
  let sinceSprout = 0;
  for (let j = 0; j <= length; j++) {
    const tip = j === length; // the last cell always lifts the tip
    const rise = tip || riseAt.has(j);
    const cellX = side < 0 ? x - 1 : x;
    // Every few flat cells an upright sprout carries a tuft of leaves.
    const sprout = !rise && ++sinceSprout >= SPROUT_EVERY && j < length - 2;
    claim(c, cellX, y - 1, rise ? (side < 0 ? "\\" : "/") : sprout ? "|" : "_", wood, subject);
    if (sprout) {
      mounds.push({ x: cellX, y: y - 2, halves: SPROUT_MOUND, subject });
      sinceSprout = 0;
    }
    if (tip) mounds.push({ x: cellX, y: y - 1, halves: TIP_MOUND, subject });
    x += side;
    if (rise) y -= 1;
  }
  return mounds;
}

/** Fills a mound with leaves, leaving one clear cell around any other subject's canopy. */
function leafOut(c: Canopy, mound: Mound, density: number): void {
  const color = subjectColor(mound.subject);
  const light = mix(color, PAPER.day, 0.25);
  mound.halves.forEach((half, row) => {
    const y = mound.y - (mound.halves.length - 1) + row;
    for (let dx = -half; dx <= half; dx++) {
      const x = mound.x + dx;
      const keep = density * (Math.abs(dx) === half ? 0.6 : 1);
      if (c.rand() > keep || c.grid.get("tree", x, y) || crowded(c, x, y, mound.subject)) continue;
      const ch = LEAF_GLYPHS[Math.floor(c.rand() * LEAF_GLYPHS.length)];
      claim(c, x, y, ch, c.rand() < 0.25 ? light : color, mound.subject);
    }
  });
}

/**
 * Puts a branch label in the free spot nearest to just under its tip. A spot is free when the
 * text and two cells on each side of it cover no wood, leaf or other label.
 */
function label(grid: Grid, text: string, fg: string, tip: Mound, side: number, maxY: number): void {
  const free = (x: number, y: number): boolean => {
    for (let i = -2; i <= text.length + 1; i++) {
      if (grid.get("tree", x + i, y) || grid.get("labels", x + i, y)) return false;
    }
    return true;
  };
  const home = tip.x + (side < 0 ? 2 - text.length : -1);
  let best: { x: number; y: number } | undefined;
  let bestCost = Infinity;
  for (let y = 3; y <= maxY; y++) {
    for (let x = 1; x + text.length < grid.cols; x++) {
      const cost = Math.abs(x - home) + 3 * Math.abs(y - (tip.y + 1));
      if (cost < bestCost && free(x, y)) {
        best = { x, y };
        bestCost = cost;
      }
    }
  }
  if (best) grid.text("labels", best.x, best.y, text, fg);
}

function tree(grid: Grid, cx: number, groundY: number, topY: number, reserved: Rect): void {
  const subjects = DEMO.subjects;
  const last = Math.max(1, subjects.length - 1);
  const height = clamp(Math.floor((groundY - topY) * 0.55), 6, 16);
  const longest = clamp(Math.floor(grid.cols * 0.3), 6, 34);
  const most = Math.max(...subjects.map((s) => s.points));
  // How far up the tree bough i sits: 0 for the lowest, 1 for the top one, in subject order.
  const lift = (i: number): number => i / last;
  // Rows above the ground where bough i leaves: the upper half, clear of the base plants.
  const up = (i: number): number => Math.round(height * (0.5 + 0.5 * lift(i)));

  // The trunk is a bundle of three strands. The first two subjects peel the outer strands away.
  for (let h = 0; h < height; h++) grid.put("tree", cx, groundY - h, "|", INK.strong);
  for (const i of [0, 1]) {
    for (let h = 0; h < up(i); h++) grid.put("tree", cx + (i ? 1 : -1), groundY - h, "|", INK.strong);
  }
  grid.put("tree", cx - 2, groundY, "/", INK.strong);
  grid.put("tree", cx + 2, groundY, "\\", INK.strong);

  const canopy: Canopy = { grid, rand: rng(DEMO.treeSeed), owner: new Map(), reserved };
  // Rises the top bough can make before its leaves would reach the sky rows.
  const topRises = groundY - up(last) + 1 - (topY + TIP_MOUND.length);
  const mounds = subjects.map((subject, i) => {
    const side = i % 2 ? 1 : -1;
    const fromTop = i < 2 || i === last;
    const corner = { x: cx + (side > 0 ? 1 : 0), y: groundY - up(i) + (fromTop ? 1 : 2) };
    const length = Math.round(longest * Math.sqrt(subject.points / most));
    // Lower boughs get a smaller share of the climb, so tips end at staggered heights.
    const rises = Math.max(1, Math.round(topRises * (0.45 + 0.55 * lift(i))) - 1);
    return bough(canopy, corner, side, length, rises, i);
  });
  // Leaves go on once all the wood is down: tips first, since they carry the labels.
  const tips = mounds.map((own) => own[own.length - 1]);
  for (const mound of [...tips, ...mounds.flatMap((own) => own.slice(0, -1))]) {
    leafOut(canopy, mound, subjects[mound.subject].leaf);
  }
  // Labels go on last, so they can dodge every bough and leaf. They stay above the base plants.
  tips.forEach((tip, i) => label(grid, `[${subjects[i].name}]`, subjectColor(i), tip, i % 2 ? 1 : -1, groundY - 6));
}

/** Plants and the animal take slots walking outward from the trunk, so nothing covers it. */
function base(grid: Grid, cx: number, groundY: number): void {
  const rand = rng(DEMO.treeSeed + 1);
  const ids = [`animals/${DEMO.animal}`, ...DEMO.plants.map((name) => `plants/${name}`)];
  let left = cx - 4;
  let right = cx + 5;
  ids.forEach((id, i) => {
    const sprite = SPRITES[id];
    if (!sprite) throw new Error(`no sprite for ${id}`);
    const gap = 1 + Math.floor(rand() * 2);
    let x: number;
    if (i % 2 === 0) {
      left -= gap + sprite.w;
      x = left;
    } else {
      x = right + gap;
      right = x + sprite.w;
    }
    if (x < 1 || x + sprite.w > grid.cols - 1) return;
    stamp(grid, id.startsWith("animals/") ? "animals" : "plants", sprite, x, groundY - sprite.h + 1, INK.strong);
  });
}

function dock(grid: Grid, y: number): void {
  const buttons = DOCK.map((name) => `[ ${name === "Inbox" ? `${name} ${DEMO.inboxCount}` : name} ]`);
  while (buttons.length > 1 && buttons.join(" ").length > grid.cols - 2) buttons.pop();
  let x = (grid.cols - buttons.join(" ").length) >> 1;
  buttons.forEach((text, i) => {
    grid.text("labels", x, y, text, i === 0 ? INK.strong : INK.soft);
    x += text.length + 1;
  });
}
