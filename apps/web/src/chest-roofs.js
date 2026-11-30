/**
 * Which roofs can hold a chest.
 * One jump from a ledge peaks at 5 m (mover jump.height) and covers about 4 m
 * sideways (walk speed 4 m/s over the 1 s jump). The drone is not a way up.
 * The building data has no ladders, so a ladder is not treated as a launch.
 * A roof is kept only if a chain of such jumps, from the street or a lower roof, reaches it.
 */

export const JUMP_HEIGHT_M = 5;
export const JUMP_REACH_M = 4;
const MIN_GAP_M = 0.5;

function ringDistance(a, b) {
  let best = Infinity;
  for (const p of a) {
    for (const q of b) {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d < best) best = d;
    }
  }
  return best;
}

export function jumpReachableRoofs(buildings) {
  const nodes = [];
  for (const building of buildings) {
    const ring = building.ring;
    if (!ring || ring.length < 3) continue;
    const ground = Number(building.ground) || 0;
    const deck = ground + (Number(building.minHeight) || 0) + Number(building.height);
    if (!Number.isFinite(deck)) continue;
    nodes.push({
      deck,
      ground,
      ring,
      x: building.x,
      z: building.z,
    });
  }

  const reachable = new Set();
  const queue = [];
  nodes.forEach((node, index) => {
    const gap = node.deck - node.ground;
    if (gap > MIN_GAP_M && gap <= JUMP_HEIGHT_M) {
      reachable.add(index);
      queue.push(index);
    }
  });

  while (queue.length) {
    const from = queue.shift();
    const lower = nodes[from];
    nodes.forEach((higher, index) => {
      if (reachable.has(index)) return;
      const gap = higher.deck - lower.deck;
      if (gap <= MIN_GAP_M || gap > JUMP_HEIGHT_M) return;
      if (ringDistance(lower.ring, higher.ring) > JUMP_REACH_M) return;
      reachable.add(index);
      queue.push(index);
    });
  }

  return [...reachable].map((index) => {
    const node = nodes[index];
    return {
      x: node.x,
      y: Math.round(node.deck * 100) / 100,
      z: node.z,
    };
  });
}
