/**
 * Aligné `lib/dropBonusChests.ts` · table coffres de points (poids 46 / 20 / 20 / 14).
 */
export const POINT_CHEST_COUNT_BY_RADIUS = { 100: 3, 250: 7, 500: 14 } as const;

export function pointChestCountForRadius(radiusM: number): number {
  if (radiusM >= 500) return 14;
  if (radiusM >= 250) return 7;
  return 3;
}

export type PointLootKind = "ranking_points" | "drone" | "speed_pct" | "force";

const TABLE: { kind: PointLootKind; weight: number }[] = [
  { kind: "ranking_points", weight: 46 },
  { kind: "drone", weight: 20 },
  { kind: "speed_pct", weight: 20 },
  { kind: "force", weight: 14 },
];

const SUM = TABLE.reduce((s, r) => s + r.weight, 0);

export function rollPointChestLoot(random = Math.random): {
  kind: PointLootKind;
  rankingPoints?: number;
} {
  let cursor = Math.min(0.999999, Math.max(0, random())) * SUM;
  let picked = TABLE[0];
  for (const row of TABLE) {
    cursor -= row.weight;
    if (cursor < 0) {
      picked = row;
      break;
    }
  }
  if (picked.kind === "ranking_points") {
    return { kind: picked.kind, rankingPoints: 6 + Math.floor(random() * 10) };
  }
  return { kind: picked.kind };
}
