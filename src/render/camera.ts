// The camera: what it looks at, how far it may travel, and how the scene is fitted to the window.

/** The camera's field of view, top to bottom. */
export const FOV = 30 * (Math.PI / 180);
/** How far the idle camera drifts to each side, in radians. */
export const DRIFT = 0.3;
/** Height the camera settles on when it comes close: the flower heads. */
const HEADS = 1.9;
/** Share of a narrow window's width the scene may take. */
const WIDTH_SHARE = 0.65;
/** Height of the plane a click lands on where nothing is drawn: about where the plots' ground lies. */
export const GROUND = -0.4;
/** Stiffness of the glide. A critically damped spring at 9 per second is within a hundredth of its goal after 0.74 s. */
const GLIDE = 9;
/** Width of the band inside the travel limit where a far goal is eased back, in world units. */
const SOFT_EDGE = 3;

export interface Camera {
  /** Radians around the target. 0 looks along -z. */
  yaw: number;
  /** Radians above the horizon. */
  pitch: number;
  dist: number;
  target: [number, number, number];
  /** Device pixels per world unit at one unit of depth. */
  focal: number;
  /** Half the window, in device pixels. */
  halfW: number;
  halfH: number;
  /** Distance the scene was framed for. Shadows keep their world size against it. */
  home: number;
  /** Haze starts this far in front of the target and is full hazeDepth further on. */
  hazeFrom: number;
  hazeDepth: number;
  /** The world thins out to black from this depth, and is gone farDepth further on. That bounds what a frame can show. */
  farFrom: number;
  farDepth: number;
  /**
   * What stands nearer the eye than this is not drawn. Left out it is 1, as the garden draws. The widget's close view sets it further out, so a limb
   * between the eye and the branch it looks at does not cover the picture.
   */
  near?: number;
}

/** The camera's axes for one frame: b points from the target back to the eye, r is screen right, u is screen up. */
export interface View {
  bx: number;
  by: number;
  bz: number;
  rx: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

export function viewOf(cam: Camera): View {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const cy = Math.cos(cam.yaw);
  const sn = Math.sin(cam.yaw);
  return { bx: sn * cp, by: sp, bz: cy * cp, rx: cy, rz: -sn, ux: -sn * sp, uy: cp, uz: -cy * sp };
}

/** Whether a ball can show in the window: in front of the eye, short of the far edge, and inside the four sides. */
export function sees(cam: Camera, v: View, x: number, y: number, z: number, radius: number): boolean {
  const dx = x - cam.target[0];
  const dy = y - cam.target[1];
  const dz = z - cam.target[2];
  const depth = cam.dist - (dx * v.bx + dy * v.by + dz * v.bz);
  if (depth + radius < 1 || depth - radius > cam.farFrom + cam.farDepth) return false;
  // Distance from each side plane, scaled by the plane's length so no square root is needed per ball.
  const side = Math.abs(dx * v.rx + dz * v.rz) * cam.focal - depth * cam.halfW;
  if (side > radius * Math.hypot(cam.focal, cam.halfW)) return false;
  const rise = Math.abs(dx * v.ux + dy * v.uy + dz * v.uz) * cam.focal - depth * cam.halfH;
  return rise <= radius * Math.hypot(cam.focal, cam.halfH);
}

/**
 * The place on the ground (x, z) seen `right` and `up` of the window's middle, in device pixels.
 * With a depth it is the surface drawn there; without one it is where the line of sight meets the ground plane.
 * Nothing comes back for a line of sight that never comes down.
 */
export function groundUnder(cam: Camera, v: View, right: number, up: number, depth = 0): [number, number] | undefined {
  const p = pointUnder(cam, v, right, up, depth);
  return p && [p[0], p[2]];
}

/** The same place as groundUnder, with its height: the surface's own for a depth, GROUND without one. A ripple starts there. */
export function pointUnder(cam: Camera, v: View, right: number, up: number, depth = 0): [number, number, number] | undefined {
  let zc = depth;
  if (!(zc > 0)) {
    const fall = (v.uy * up) / cam.focal - v.by;
    if (fall >= 0) return undefined;
    zc = (GROUND - cam.target[1] - v.by * cam.dist) / fall;
  }
  const back = cam.dist - zc;
  const k = zc / cam.focal;
  return [
    cam.target[0] + v.bx * back + (v.rx * right + v.ux * up) * k,
    cam.target[1] + v.by * back + v.uy * up * k,
    cam.target[2] + v.bz * back + (v.rz * right + v.uz * up) * k,
  ];
}

/** What the camera frames: the highest and lowest points of the scene. */
export interface Bounds {
  top: number;
  floor: number;
}

/** Holds the camera and every rule about where it may go. */
export class Rig {
  readonly cam: Camera;
  /** The heading the user chose. The idle drift is added on top of it. */
  heading = 0;
  /** How far from the tree the target may travel toward (x, z), in world units. The grown world sets it. */
  limit: (x: number, z: number) => number = () => 0;
  private near = 0;
  private middle = 0;
  /** Where the target is gliding to on the ground (x, z), and how fast it moves. */
  private readonly goal = [0, 0];
  /** The place last asked for, before the soft edge eases it. pan starts here, so a key and its opposite cancel out. */
  private readonly want = [0, 0];
  private readonly speed = [0, 0];

  constructor(bounds: Bounds) {
    this.cam = {
      yaw: 0,
      pitch: 0.16,
      dist: 1,
      target: [0, 0, 0],
      focal: 1,
      halfW: 1,
      halfH: 1,
      home: 1,
      hazeFrom: 6,
      hazeDepth: 16,
      farFrom: 1,
      farDepth: 30,
    };
    this.frame(bounds);
  }

  /**
   * Frames the scene between these heights. The tree grows, so this is called again when it does:
   * the view keeps its zoom as a share of the home distance, and the gaze follows.
   */
  frame(bounds: Bounds): void {
    const { cam } = this;
    const share = cam.dist / cam.home;
    // Stand far enough back that the island, the tree and a margin fit the height.
    const home = (bounds.top - bounds.floor + 1.8) / (2 * Math.tan(FOV / 2));
    this.near = home * 0.3;
    // The island's near rim shows below its floor, so the gaze sits a little under the true middle.
    this.middle = (bounds.top + bounds.floor) / 2 - 0.25;
    cam.home = home;
    // The fade starts behind the island at the widest zoom, so the home view never thins.
    cam.farFrom = home * 1.4 + 16;
    this.zoomTo(home * share);
  }

  /** Sets the distance. Coming closer lowers the gaze from mid-tree to the flowers at the foot. */
  zoomTo(dist: number): void {
    const { cam, near, middle } = this;
    cam.dist = Math.min(cam.home * 1.4, Math.max(near, dist));
    cam.target[1] = HEADS + (middle - HEADS) * Math.min(1, (cam.dist - near) / (cam.home - near)) ** 2;
  }

  /** Turns by a drag of dx, dy pixels. */
  turn(dx: number, dy: number): void {
    this.heading -= dx * 0.008;
    this.cam.pitch = Math.min(1.2, Math.max(-0.05, this.cam.pitch + dy * 0.005));
  }

  /** Fits the scene to a window of device pixels: to its height, or to its width when it is narrow. Returns the fitted size. */
  fit(width: number, height: number): number {
    const size = Math.min(height, width * WIDTH_SHARE);
    this.cam.focal = size / (2 * Math.tan(FOV / 2));
    this.cam.halfW = width / 2;
    this.cam.halfH = height / 2;
    return size;
  }

  /** Points the camera for a frame. clock is the motion shown so far in ms, so a pause holds the drift where it is. */
  aim(clock: number): void {
    this.cam.yaw = this.heading + DRIFT * Math.sin(clock * 0.00013);
  }

  /**
   * Sends the target to a place on the ground. The limit is soft because the world's reach is an easing value,
   * not a hard edge: a goal in the last SOFT_EDGE units, or past them, is eased back so it never lands beyond the limit.
   */
  travel(x: number, z: number, glide: boolean): void {
    const limit = this.limit(x, z);
    // A held key must not wind the raw request up without end, so it stops just past the soft band.
    const reach = Math.hypot(x, z);
    const cap = reach > limit + SOFT_EDGE ? (limit + SOFT_EDGE) / reach : 1;
    this.want[0] = x * cap;
    this.want[1] = z * cap;
    const r = reach * cap;
    const free = Math.max(0, limit - SOFT_EDGE);
    const eased = r > free ? free + (limit - free) * (1 - Math.exp(-(r - free) / SOFT_EDGE)) : r;
    const k = r > 0 ? eased / r : 0;
    this.goal[0] = this.want[0] * k;
    this.goal[1] = this.want[1] * k;
    if (!glide) this.settle();
  }

  /** Moves the goal across the ground as the screen shows it: `right` along the window, `ahead` into it. */
  pan(right: number, ahead: number, glide: boolean): void {
    const sn = Math.sin(this.cam.yaw);
    const cy = Math.cos(this.cam.yaw);
    this.travel(this.want[0] + right * cy - ahead * sn, this.want[1] - right * sn - ahead * cy, glide);
  }

  /** Ends a glide at its goal at once. */
  settle(): void {
    this.cam.target[0] = this.goal[0];
    this.cam.target[2] = this.goal[1];
    this.speed[0] = this.speed[1] = 0;
  }

  /** Whether the target has yet to reach its goal. */
  get gliding(): boolean {
    return this.cam.target[0] !== this.goal[0] || this.cam.target[2] !== this.goal[1];
  }

  /** Moves the target toward its goal for ms of time. The spring is solved exactly, so a long frame cannot overshoot. */
  step(ms: number): void {
    const t = ms / 1000;
    const decay = Math.exp(-GLIDE * t);
    let rest = true;
    for (let k = 0; k < 2; k++) {
      const off = this.cam.target[k * 2] - this.goal[k];
      const pull = (this.speed[k] + GLIDE * off) * t;
      this.cam.target[k * 2] = this.goal[k] + (off + pull) * decay;
      this.speed[k] = (this.speed[k] - GLIDE * pull) * decay;
      rest &&= Math.abs(this.cam.target[k * 2] - this.goal[k]) < 0.004 && Math.abs(this.speed[k]) < 0.02;
    }
    if (rest) this.settle();
  }
}
