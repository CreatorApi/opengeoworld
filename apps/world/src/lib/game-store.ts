import { Store } from "@/hooks/use-store";

interface GameState {
  started: boolean;
  paused: boolean;
  flying: boolean;
  chestFound: boolean;
  /** Montmartre walk: the drone is a pickup, not a free button. */
  pickupMode: boolean;
  /** Seconds left on the current pickup. 0 means on foot, at normal speed. */
  powerSeconds: number;
  /** Which ground item is active. Shoes and the drone loot do not run together. */
  powerKind: "none" | "sprint" | "fly";
  /** Montmartre: the pickaxe is required to break the chest. */
  pickaxe: boolean;
  pickaxePower: number;
  /** Blows still needed with the current power. */
  pickaxeBlowsLeft: number;
  pickaxeNear: boolean;
  /** Large line after a player picks up a diamond pack. Visible to everyone in the Drop. */
  foundBanner: string | null;
  /** Packs / items picked up during this Drop. Session only, not a wallet credit. */
  basket: { id: string; name: string; diamonds: number; kind?: "diamonds" | "drone" }[];
  /** Charges drone butin non utilisées · activation au clic UI. */
  droneCharges: number;
  /** Ranked by points after the creator chest. The session stays open. */
  podium: { place: number; name: string; points: number }[] | null;
  /** Waiting room: walk on the chosen decoration, not in the city. */
  lobby: boolean;
  /** Creator name, then the neighbourhood, shown once when the walk starts. */
  zoneIntro: { creator: string; zone: string } | null;
  /** Cycle jour/nuit Trosor · source de vérité HUD (URL night=1 / wx). */
  isNight: boolean;
  weatherState: "soleil" | "pluie" | "brouillard" | "neige" | null;
}

export const gameStore = new Store<GameState>({
  started: false,
  paused: false,
  flying: false,
  chestFound: false,
  pickupMode: false,
  powerSeconds: 0,
  powerKind: "none",
  pickaxe: false,
  pickaxePower: 1,
  pickaxeBlowsLeft: 0,
  pickaxeNear: false,
  foundBanner: null,
  basket: [],
  droneCharges: 0,
  podium: null,
  lobby: false,
  zoneIntro: null,
  isNight: false,
  weatherState: null,
});

export function setFlying(flying: boolean) {
  gameStore.update({ flying });
}

export function setStarted(started: boolean) {
  gameStore.update({ started });
}

export function setPaused(paused: boolean) {
  gameStore.update({ paused });
}

export function setChestFound(chestFound: boolean) {
  gameStore.update({ chestFound });
}

export function setPickupMode(pickupMode: boolean) {
  gameStore.update({ pickupMode });
}

export function setGroundPower(powerSeconds: number, powerKind: "none" | "sprint" | "fly") {
  gameStore.update({ powerSeconds, powerKind });
}

export function setLobby(lobby: boolean) {
  gameStore.update({ lobby });
}

export function setZoneIntro(zoneIntro: { creator: string; zone: string } | null) {
  gameStore.update({ zoneIntro });
}

export function setFoundBanner(foundBanner: string | null) {
  gameStore.update({ foundBanner });
}

export function setBasket(
  basket: { id: string; name: string; diamonds: number; kind?: "diamonds" | "drone" }[],
) {
  gameStore.update({ basket });
  const total = basket.reduce((sum, pack) => sum + pack.diamonds, 0);
  try {
    window.parent?.postMessage({ type: "world:basket", diamonds: total }, "*");
  } catch {
    /* hors iframe */
  }
}

export function setDroneCharges(droneCharges: number) {
  gameStore.update({ droneCharges: Math.max(0, Math.round(droneCharges)) });
}

export function setPodium(podium: { place: number; name: string; points: number }[] | null) {
  gameStore.update({ podium });
}

export function setPickaxe(state: {
  pickaxe: boolean;
  pickaxePower?: number;
  pickaxeBlowsLeft?: number;
  pickaxeNear?: boolean;
}) {
  gameStore.update(state);
}

export function setDayNight(input: {
  isNight: boolean;
  weatherState?: "soleil" | "pluie" | "brouillard" | "neige" | null;
}) {
  const weatherState =
    input.weatherState === undefined ? gameStore.state.weatherState : input.weatherState;
  gameStore.update({ isNight: !!input.isNight, weatherState });
  try {
    window.parent?.postMessage(
      {
        type: "world:dayNight",
        isNight: !!input.isNight,
        weatherState,
      },
      "*",
    );
  } catch {
    /* hors iframe */
  }
}
