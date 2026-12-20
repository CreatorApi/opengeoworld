/**
 * Drone butin de coffre (Drop Maison / OpenGeoWorld pickup).
 *
 * Durée d'utilisation au clic · calibrable.
 * Ne pas changer sans validation produit explicite.
 */
export const DRONE_LOOT_USE_SECONDS = 15;

/**
 * Probabilité qu’un drone tombe à la casse d’un coffre.
 *
 * Formule · inversement proportionnelle au nombre de coffres N :
 *   p = clamp(0.35 / N, 0.05, 0.28)
 *
 * - 1 coffre → plafond 28 %
 * - 3 coffres → ~12 %
 * - 7+ coffres → plancher 5 %
 *
 * Évite 0 % et 100 %. Une seule tirage par casse de coffre.
 */
export function droneLootChance(chestCountOnMap: number): number {
  const n = Math.max(1, Math.round(chestCountOnMap));
  return Math.min(0.28, Math.max(0.05, 0.35 / n));
}

export function rollDroneLoot(chestCountOnMap: number, random = Math.random): boolean {
  return random() < droneLootChance(chestCountOnMap);
}
