// The grown world around the island: finds the plots a camera can see, builds their meshes when first needed, and keeps a bounded number of them.

import { FLOOR, hash32, type Plot, plotCount, plotsInRect, REACH_MAX, SPACING, TOP_MAX, worldRadius } from "../world/world";
import { type Camera, groundUnder, sees, type View } from "./camera";
import { buildMesh, type Detail, type Mesh } from "./garden";

/** Plots this close to the camera's target are built in full; out to MID they keep a quarter of their grass and plain shapes for trees, small things and flowers; further ones are bare ground, with each tree a stem and one shape so the skyline holds. World units. */
const NEAR = 10;
const MID = 24;
/** The world is looked up in square tiles this wide, so a plot is generated once and then found again. */
const TILE = 16;
/** A ball around a tile's middle that holds everything any plot centred in the tile can show: half the tile's diagonal plus the furthest a tree reaches sideways, over the whole range of heights. */
const TILE_Y = (TOP_MAX + FLOOR) / 2;
const TILE_BALL = Math.hypot(TILE * Math.SQRT1_2 + REACH_MAX, (TOP_MAX - FLOOR) / 2);
/** Most vertices kept in built meshes, and most tiles of plots. Older ones are dropped first; what the current frame shows is never dropped. */
export const CAP_VERTS = 400_000;
export const CAP_TILES = 160;
/** Time a frame may spend looking up and building. Past it, plots wait for the next frame in a cheaper form. Bare ground gets a little longer, so new land shows at once. */
const BUILD_MS = 4;
const BARE_MS = 2;
const DETAILS: Detail[] = [0, 1, 2];
const CORNERS = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

/** Marks an entry of a Map as the newest, so the oldest are the first it lists. */
function touch<K, V>(map: Map<K, V>, key: K, value: V): V {
  map.delete(key);
  map.set(key, value);
  return value;
}

export class Terrain {
  /** Built meshes by plot and detail, least recently shown first. */
  private readonly meshes = new Map<number, Mesh>();
  /** Plots by the tile their centre lies in, least recently used first. */
  private readonly tiles = new Map<number, Plot[]>();
  private readonly count: number;
  /** No plot's centre lies further than this from the tree. */
  private readonly edge: number;
  /** Vertices held in built meshes. */
  verts = 0;
  /** Plots shown in the last frame at each detail. */
  readonly shown = [0, 0, 0];
  /** True when the last frame ran out of time and showed some plots in a cheaper form, or not yet. */
  waiting = false;

  constructor(
    private readonly seed: number,
    private readonly points: number,
  ) {
    this.count = plotCount(points);
    // The radius is the last finished ring; the ring being filled lies one spacing further, and a centre is nudged less than a spacing off its cell.
    this.edge = worldRadius(points) + SPACING * 2.5;
  }

  get pieces(): number {
    return this.meshes.size;
  }

  get tilesHeld(): number {
    return this.tiles.size;
  }

  /** Adds the meshes of every plot the camera can see to `out`. Cost follows what is in view, not the size of the garden. */
  pick(cam: Camera, view: View, out: Mesh[]): void {
    this.waiting = false;
    this.shown.fill(0);
    if (this.count < 2) return;
    const deadline = performance.now() + BUILD_MS;
    const first = out.length;
    let tilesUsed = 0;

    // Everything visible lies between the eye and the far corners of the view, so their box on the ground bounds the search.
    const far = cam.farFrom + cam.farDepth;
    const tx = cam.target[0];
    const tz = cam.target[2];
    let x0 = tx + view.bx * cam.dist, x1 = x0;
    let z0 = tz + view.bz * cam.dist, z1 = z0;
    for (const [sx, sy] of CORNERS) {
      const corner = groundUnder(cam, view, sx * cam.halfW, sy * cam.halfH, far);
      if (!corner) continue;
      x0 = Math.min(x0, corner[0]);
      x1 = Math.max(x1, corner[0]);
      z0 = Math.min(z0, corner[1]);
      z1 = Math.max(z1, corner[1]);
    }
    const tile = (v: number): number => Math.floor(Math.max(-this.edge, Math.min(this.edge, v)) / TILE);
    // A plot whose centre is outside the box can still have ground or a tree's crown in view.
    for (let j = tile(z0 - REACH_MAX); j <= tile(z1 + REACH_MAX); j++) {
      for (let i = tile(x0 - REACH_MAX); i <= tile(x1 + REACH_MAX); i++) {
        if (!sees(cam, view, (i + 0.5) * TILE, TILE_Y, (j + 0.5) * TILE, TILE_BALL)) continue;
        const plots = this.tile(i, j, deadline);
        if (!plots) continue;
        tilesUsed++;
        for (const p of plots) {
          // The ball around the plot's own bounds: as wide as its furthest crown, from the lowest earth to its tallest tree.
          const half = (p.top - FLOOR) / 2;
          if (!sees(cam, view, p.x, FLOOR + half, p.z, Math.hypot(p.reach, half))) continue;
          const d = Math.hypot(p.x - tx, p.z - tz);
          const mesh = this.mesh(p, d < NEAR ? 0 : d < MID ? 1 : 2, deadline);
          if (mesh) out.push(mesh);
        }
      }
    }

    // Drop the oldest until the caps hold. The newest entries are this frame's own, so they stay.
    const used = out.length - first;
    for (const [key, mesh] of this.meshes) {
      if (this.verts <= CAP_VERTS || this.meshes.size <= used) break;
      this.meshes.delete(key);
      this.verts -= mesh.verts;
    }
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= Math.max(CAP_TILES, tilesUsed)) break;
      this.tiles.delete(key);
    }
  }

  /** The plots whose centres lie in tile (i, j). Nothing comes back when the frame has no time left to look them up. */
  private tile(i: number, j: number, deadline: number): Plot[] | undefined {
    // Tiles are numbered from a corner far outside any world, so one number names a tile.
    const key = (i + 0x8000) * 0x10000 + (j + 0x8000);
    const known = this.tiles.get(key);
    if (known) return touch(this.tiles, key, known);
    if (performance.now() > deadline) {
      this.waiting = true;
      return undefined;
    }
    const x = i * TILE;
    const z = j * TILE;
    // Plot 0 is the island, which the garden mesh already draws.
    const inside = plotsInRect(this.seed, this.points, x, z, x + TILE, z + TILE).filter((p) => p.index > 0 && p.x >= x && p.x < x + TILE && p.z >= z && p.z < z + TILE);
    return touch(this.tiles, key, inside);
  }

  /** The mesh of a plot at the wanted detail, or at the nearest cheaper one when the frame has no time left to build it. Nothing comes back when even bare ground has to wait. */
  private mesh(p: Plot, want: Detail, deadline: number): Mesh | undefined {
    for (const detail of DETAILS) {
      if (detail < want) continue;
      const key = p.index * 3 + detail;
      let mesh = this.meshes.get(key);
      if (!mesh && performance.now() <= deadline + (detail === 2 ? BARE_MS : 0)) {
        mesh = buildMesh([{ kind: "plot", plot: p, detail, world: this.seed }], hash32(this.seed, p.index));
        this.verts += mesh.verts;
      }
      if (mesh) {
        this.shown[detail]++;
        return touch(this.meshes, key, mesh);
      }
      this.waiting = true;
    }
    return undefined;
  }
}
