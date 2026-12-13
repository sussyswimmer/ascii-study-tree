// Asserts the camera rig's travel contract: opposite pans cancel at the rim, a glide finishes on its goal, travel without a glide is immediate, and no goal passes the limit.
// Usage: node scripts/check-camera.ts
import assert from "node:assert/strict";
import { Rig } from "../src/render/camera.ts";

const LIMIT = 10;
const ok = (name: string): void => console.log(`  ok  ${name}`);
const made = (): Rig => {
  const rig = new Rig({ top: 12, floor: -3 });
  rig.limit = () => LIMIT;
  return rig;
};

// 1. A key and its opposite cancel out, at the rim and with the view turned.
for (const heading of [0, 0.7, -2.1]) {
  for (const [x, z] of [[9, 0], [0, -9.5], [6.5, 6.5]]) {
    const rig = made();
    rig.heading = heading;
    rig.aim(0);
    rig.travel(x, z, false);
    const [x0, z0] = [rig.cam.target[0], rig.cam.target[2]];
    for (let round = 0; round < 3; round++) {
      rig.pan(2.4, 0, false);
      rig.pan(-2.4, 0, false);
      assert.ok(Math.abs(rig.cam.target[0] - x0) < 1e-9, `x back at heading ${heading} from ${x},${z}`);
      assert.ok(Math.abs(rig.cam.target[2] - z0) < 1e-9, `z back at heading ${heading} from ${x},${z}`);
    }
  }
}
ok("pan and its opposite return to the start");

// 2. A glide ends, and ends exactly on its goal.
{
  const rig = made();
  const reference = made();
  reference.travel(7, 3, false);
  rig.travel(7, 3, true);
  assert.equal(rig.gliding, true);
  let calls = 0;
  while (rig.gliding && calls < 60) {
    rig.step(33);
    calls++;
  }
  assert.equal(rig.gliding, false, `finished within 60 steps (took ${calls})`);
  assert.equal(rig.cam.target[0], reference.cam.target[0]);
  assert.equal(rig.cam.target[2], reference.cam.target[2]);
}
ok("a glide finishes on its goal");

// 3. Without a glide the target is on the goal at once.
{
  const rig = made();
  rig.travel(4, -2, false);
  assert.equal(rig.gliding, false);
  assert.deepEqual([rig.cam.target[0], rig.cam.target[2]], [4, -2]);
}
ok("travel without a glide is immediate");

// 4. No goal ends beyond the limit, however far it asks or however long a key is held.
{
  const rig = made();
  for (const [x, z] of [[10, 0], [50, 50], [-1e6, 3], [0, -11]]) {
    rig.travel(x, z, false);
    assert.ok(Math.hypot(rig.cam.target[0], rig.cam.target[2]) <= LIMIT, `limit held for ${x},${z}`);
  }
  for (let held = 0; held < 500; held++) rig.pan(3, 0, false);
  assert.ok(Math.hypot(rig.cam.target[0], rig.cam.target[2]) <= LIMIT, "limit held under a held key");
  for (let held = 0; held < 5; held++) rig.pan(-3, 0, false);
  assert.ok(rig.cam.target[0] < 0, "a held key does not leave the view wound up at the far side");
}
ok("the limit holds");

console.log("check:camera OK");
