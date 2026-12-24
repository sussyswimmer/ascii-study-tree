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
/**
 * What covers the foot of the garden's window: the shell's composer, its box and the gap under it, in CSS px (shell.css: `.composer` bottom 16px,
 * `.composer-box` height 52px). The garden hands it to Rig.fit at the window's scale, with a row of glyphs over it; the widget and every other
 * rig cover nothing. The quiet "Tracking" line of a detected session stands a little higher and is not counted: it hides no plant, and the view
 * should not move when it comes and goes.
 */
export const COMPOSER_PX = 68;
/** The tilt a garden opens with. A covered band is framed for it, whatever the view has been turned to since. */
const TILT = 0.16;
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
  /** Height of what must stay in sight at the top when a band is covered (Rig.fit): the tree's head. What is over it may be given up. Left out, it is the top. */
  head?: number;
  /**
   * The edge of the ground that has to show over a covered band (Rig.fit): how far it lies from the scene's middle, toward the eye at any heading,
   * and its height. Left out, it is the floor under the middle.
   */
  edge?: readonly [reach: number, height: number];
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
  private bounds: Bounds;
  /** Device pixels at the window's foot that something covers. */
  private covered = 0;
  /** Where the target is gliding to on the ground (x, z), and how fast it moves. */
  private readonly goal = [0, 0];
  /** The place last asked for, before the soft edge eases it. pan starts here, so a key and its opposite cancel out. */
  private readonly want = [0, 0];
  private readonly speed = [0, 0];

  constructor(bounds: Bounds) {
    this.bounds = bounds;
    this.cam = {
      yaw: 0,
      pitch: TILT,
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
    this.bounds = bounds;
    this.place();
  }

  /** Works out the home distance and the gaze from the scene's bounds, the window and what is covered at its foot. */
  private place(): void {
    const { cam } = this;
    const { top, floor } = this.bounds;
    const share = cam.dist / cam.home;
    // Stand far enough back that the island, the tree and a margin fit the height.
    let home = (top - floor + 1.8) / (2 * Math.tan(FOV / 2));
    // The island's near rim shows below its floor, so the gaze sits a little under the true middle.
    let middle = (top + floor) / 2 - 0.25;
    if (this.covered > 0) {
      // Something covers the window's foot (the garden's composer). Where the ground's edge would be drawn under it, the camera looks lower, by
      // just what brings the edge up onto the band's top: a young tree has sky to spare over it and keeps its size. Only when the tree's head
      // would then be drawn higher than the scene's top was does the camera stand back as well, by just what keeps it there. The two rules are
      // one line each in the distance and the gaze and meet where the head comes to that height, so the view never jumps as the tree grows.
      // Nothing else changes, so a window the scene does not fill is framed as before.
      const [reach, ground] = this.bounds.edge ?? [0, floor];
      const tall = Math.min(top, this.bounds.head ?? top);
      const [c, s] = [Math.cos(TILT), Math.sin(TILT)];
      const f = cam.focal;
      // How far under the window's middle the edge may be drawn, and how far over it the top is.
      const line = cam.halfH - this.covered;
      const head = ((top - middle) * c * f) / (home - (top - middle) * s);
      const edge = (((middle - ground) * c + reach * s) * f) / (home + (middle - ground) * s - reach * c);
      if (edge > line) {
        middle = ground + (line * (home - reach * c) - reach * s * f) / (f * c - line * s);
        const k = (f * c + head * s) / head;
        if ((tall - middle) * k > home) {
          const drop = ((tall - ground) * (f * c - line * s) + reach * (f * s + line * c)) / (line * k - line * s + f * c);
          middle = tall - drop;
          home = drop * k;
        }
      }
    }
    this.near = home * 0.3;
    this.middle = middle;
    cam.home = home;
    // The fade starts behind the island at the widest zoom, so the home view never thins.
    cam.farFrom = home * 1.4 + 16;
    this.zoomTo(home * share);
  }

  /** Sets the distance. Coming closer lowers the gaze from mid-tree to the flowers at the foot. */
  zoomTo(dist: number): void {
    const { cam, near } = this;
    cam.dist = Math.min(cam.home * 1.4, Math.max(near, dist));
    cam.target[1] = this.gaze(cam.dist);
  }

  /** The height the gaze rests on at a distance: mid-scene from the opening distance out, the flower heads close up. */
  private gaze(dist: number): number {
    const { cam, near, middle } = this;
    return HEADS + (middle - HEADS) * Math.min(1, (dist - near) / (cam.home - near)) ** 2;
  }

  /**
   * The camera as it would be at `zoom` times its distance, turned by `yaw` and tilted by `pitch` radians from where it is: the opening's camera
   * (opening.ts), which begins low and close and draws back. The rig itself is not moved, so with 1, 0 and 0 this is the rig's own camera, and
   * whatever the user does meanwhile is kept. It comes no closer than the rig lets a zoom come.
   */
  seen(zoom: number, yaw: number, pitch: number): Camera {
    const { cam } = this;
    if (zoom === 1 && yaw === 0 && pitch === 0) return cam;
    const dist = Math.min(cam.home * 1.4, Math.max(this.near, cam.dist * zoom));
    return { ...cam, dist, yaw: cam.yaw + yaw, pitch: Math.min(1.2, Math.max(-0.05, cam.pitch + pitch)), target: [cam.target[0], this.gaze(dist), cam.target[2]] };
  }

  /** Turns by a drag of dx, dy pixels. */
  turn(dx: number, dy: number): void {
    this.heading -= dx * 0.008;
    this.cam.pitch = Math.min(1.2, Math.max(-0.05, this.cam.pitch + dy * 0.005));
  }

  /**
   * Fits the scene to a window of device pixels: to its height, or to its width when it is narrow. Returns the fitted size. `covered` is how many
   * pixels at the window's foot something covers (never counted past a quarter of its height): the scene is then framed in what is left above them,
   * its ground's edge on the band's top or over it, and its head (Bounds.head) no higher in the window than the scene's top was.
   */
  fit(width: number, height: number, covered = 0): number {
    const size = Math.min(height, width * WIDTH_SHARE);
    this.cam.focal = size / (2 * Math.tan(FOV / 2));
    this.cam.halfW = width / 2;
    this.cam.halfH = height / 2;
    const was = this.covered;
    this.covered = Math.max(0, Math.min(covered, height / 4));
    // With nothing covered, now or before, the framing does not depend on the window.
    if (was > 0 || this.covered > 0) this.place();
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
