import {
  Camera,
  type Space,
  AvatarComponent,
  createInputs,
  Keyboard,
  Gamepad,
  Mouse,
  Touch,
  Custom,
  Interactions,
  Processors,
  withProcessors,
} from "@opengeoworld/engine";
import {
  Mover,
  ThirdPersonCameraRig,
  createMoverAnimStateMachine,
} from "@opengeoworld/engine/controls";
import type { MoverAnimLocomotionState } from "@opengeoworld/engine/controls";
import {
  BoxGeometry,
  CanvasTexture,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  Quaternion,
  Raycaster,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
  type Material,
} from "three";
import { createDrone, type Drone } from "@/lib/drone";
import { DRONE_LOOT_USE_SECONDS } from "@/lib/droneLoot";
import { pointChestCountForRadius, rollPointChestLoot } from "@/lib/pointChestLoot";
import { makePirateChestMesh, makeTargetLootMesh, preloadLootModels, preloadPirateChest } from "@/lib/pirate-chest";
import { createWater, type Water } from "@/lib/water";
import { createGame, BASE_PATH } from "@/lib/utils";
import { DRONE_START_HEIGHT, loadCurrentPlace } from "@/lib/place";
import { playChestHit } from "@/lib/chest-hit-sound";
import { playPickaxeSwing, updateFootsteps } from "@/lib/field-sounds";
import { selectLobbyTheme } from "@/lib/lobby-themes";
import { makePlayerBadge, RemoteAvatarLayer, type RemotePlayerPose } from "@/lib/remote-avatars";
import {
  gameStore,
  setStarted,
  setPaused,
  setFlying,
  setChestFound,
  setPickupMode,
  setGroundPower,
  setPickaxe,
  setFoundBanner,
  setBasket,
  setDayNight,
  setDroneCharges,
  setPodium,
  setLobby,
  setZoneIntro,
} from "@/lib/game-store";

// --- Input definitions ---
const GAMEPLAY_INPUTS = {
  Move: {
    type: "vector2" as const,
    bindings: [
      Keyboard.wasd(),
      Keyboard.arrows(),
      Gamepad.leftStick(),
      Gamepad.dpad(),
      Touch.joystick(),
    ],
  },
  Look: {
    type: "vector2" as const,
    bindings: [
      Mouse.pointerLockDelta(),
      withProcessors(Touch.delta(), Processors.scaleVector2(-1)),
      Gamepad.rightStick(),
    ],
  },
  Zoom: {
    type: "value" as const,
    bindings: [Mouse.wheel()],
  },
  Jump: {
    type: "button" as const,
    bindings: [
      Keyboard.button("Space"),
      Gamepad.button("A"),
      Custom.button("jump"),
    ],
    interactions: [Interactions.press()],
  },
  // On foot Shift sprints; while flying it descends (and Space climbs).
  Sprint: {
    type: "button" as const,
    bindings: [
      Keyboard.button("ShiftLeft"),
      Keyboard.button("ShiftRight"),
      Gamepad.button("LB"),
      Custom.button("down"), // touch: the drone's Down button
    ],
  },
  ToggleFly: {
    type: "button" as const,
    bindings: [Keyboard.button("KeyF"), Keyboard.button("KeyK"), Gamepad.button("Y"), Custom.button("fly")],
    interactions: [Interactions.press()],
  },
} as const;

// --- Animation clip names ---
const ANIMS = {
  idle: "idle",
  walk: "walk",
  run: "run",
  sprint: "sprint",
  jump_idle: "jump_idle",
  jump_walking: "jump_walking",
  jump_running: "jump_running",
  jump_sprinting: "jump_sprinting",
  jump_double: "jump_double",
  falling: "falling",
  drop_idle: "drop_idle",
  drop_walking: "drop_walking",
  drop_walking_roll: "drop_walking_roll",
  drop_running: "drop_running",
  drop_running_roll: "drop_running_roll",
  drop_sprinting: "drop_sprinting",
  drop_sprinting_roll: "drop_sprinting_roll",
};

function getJumpClip(state: MoverAnimLocomotionState): string {
  switch (state) {
    case "walk":
      return ANIMS.jump_walking;
    case "run":
      return ANIMS.jump_running;
    case "sprint":
      return ANIMS.jump_sprinting;
    default:
      return ANIMS.jump_idle;
  }
}

function getLandingClip(
  state: MoverAnimLocomotionState,
  velocityY: number,
): string {
  const roll = velocityY < -0.6;
  switch (state) {
    case "walk":
      return roll ? ANIMS.drop_walking_roll : ANIMS.drop_walking;
    case "run":
      return roll ? ANIMS.drop_running_roll : ANIMS.drop_running;
    case "sprint":
      return roll ? ANIMS.drop_sprinting_roll : ANIMS.drop_sprinting;
    default:
      return ANIMS.drop_idle;
  }
}

// --- Movement tuning ---
/** Walk speed, metres per second, for every play zone. Sprint and the drone are the only boosts. */
const SPEED = 4;
const SPRINT_BOOST = 1.5;
const GRAVITY = -1.81;
/** Horizontal speed multiplier while flying. */
const FLY_BOOST = 2.5;
/** Climb / descend speed while flying (same per-step units as the mover's x/z). */
const FLY_VERTICAL_SPEED = 14;
/** Near zero while flying so the camera keeps up vertically (rig default 0.17). */
const CAMERA_ALTITUDE_SMOOTHING = 0.17;
const FLYING_ALTITUDE_SMOOTHING = 0.01;
/** Drone camera: distance behind the drone, and the initial downward tilt for the overview. */
const DRONE_CAMERA_DISTANCE = 16;
// Polar angle of the overview camera (0 = straight above the drone, PI/2 = level).
const DRONE_START_PHI = 0.95;
/** How often the player position is posted to an embedding page (minimap), in seconds. */
const POSITION_POST_INTERVAL = 0.1;
/** Course (chaussures) · fenêtre courte. Le drone butin utilise `DRONE_LOOT_USE_SECONDS`. */
const SPRINT_PICKUP_SECONDS = 10;
const PICKUP_REACH = 1.6;
const CHEST_REACH = 2.2;

// Module-level reference for external control
let scriptInstance: GameScript | null = null;

export function startGame() {
  scriptInstance?.start();
}

export function togglePause() {
  scriptInstance?.togglePause();
}

/** Drone <-> on foot (F on a keyboard): the touch HUD's Fly / Land button. */
export function toggleFlying() {
  scriptInstance?.toggleFlying();
}

export function swingPickaxe() {
  scriptInstance?.swingPickaxe();
}

/** Active une charge drone butin (clic UI) · durée `DRONE_LOOT_USE_SECONDS`. */
export function activateDroneLoot() {
  scriptInstance?.activateDroneLoot();
}

export class GameScript {
  private space: Space | null = null;
  private cleanup: (() => void) | null = null;
  private _player: AvatarComponent | null = null;
  private chest: Object3D | null = null;
  /** Identical chests. `target` is the creator lot. It is never shown before the pickup. */
  private chests: {
    id: string;
    mesh: Object3D;
    target: boolean;
    blows: number;
    hp: number;
    shake: number;
    opening?: boolean;
  }[] = [];
  private chestSeq = 0;
  private shards: { mesh: Mesh; velocity: Vector3; spin: Vector3; life: number }[] = [];
  /** Same look for a trap and for the creator chest. Only this client can walk over it. */
  private lootDrops: {
    mesh: Group;
    target: boolean;
    velocityY: number;
    ready: number;
    diamonds: number;
    kind: "diamonds" | "drone";
  }[] = [];
  /** Instant où le coffre cible peut apparaître · jamais affiché au joueur. */
  private wantedAt = 0;
  private wantedSpawned = false;
  private lootTapBound = false;
  private lootPointer = { x: 0, y: 0, down: false };
  private readonly lootRay = new Raycaster();
  private readonly lootNdc = new Vector2();
  /** Charges drone butin en inventaire · activation au clic. */
  private droneCharges = 0;
  private heldPickaxe: Group | null = null;
  /** Sync inventaire RN · false tant que hands ≠ pickaxe. */
  private equippedPickaxe = false;
  /** Dernier loadout reçu · réappliqué au start si le message arrive trop tôt. */
  private pendingEquipment: {
    hands?: string | null;
    head?: string | null;
    torso?: string | null;
    feet?: string | null;
    legs?: string | null;
  } | null = null;
  /** Co-joueurs / bots démo · visibles dans le monde 3D (sync world:players). */
  private remoteAvatars = new RemoteAvatarLayer();
  private remoteAvatarsAttached = false;
  private playerLevelBadge: Sprite | null = null;
  /**
   * Pièces d’équipement parentées aux bones VRM (CPU anim).
   * Clé = id pièce · retirées/recréées à chaque sync loadout.
   */
  private gearBonePieces = new Map<string, Group>();
  /** Rest pose in the hand. A swing raises above it, then chops back through it. */
  private pickaxeRestX = 0.45;
  private pickaxeRestZ = 0.35;
  private swingLeft = 0;
  private swingStruck = false;
  private swingSounded = false;
  private readonly swingDuration = 0.9;
  private swingBonesBound = false;
  private readonly swingBones: Partial<Record<string, Object3D>> = {};
  private readonly swingBase = new Map<Object3D, Quaternion>();
  private readonly swingApplied = new Map<Object3D, Quaternion>();
  private readonly swingEuler = new Euler();
  private readonly swingQuat = new Quaternion();
  private breakerName = "Joueur";
  private breakerUsername = "";
  private dropId = "";
  /** Roofs kept because a jump from a ledge reaches them. Null until the place is rebuilt. */
  private chestRoofs: { x: number; y: number; z: number }[] | null = null;
  /** Rayon du modèle 3D (m) · repli si l’URL monde n’a pas `radius`. */
  private placeRadiusM = 100;
  /** Relances si le joueur n’est pas encore dans la scène au premier spawn. */
  private chestSpawnTries = 0;
  /** Hauteur du joueur au dernier essai · attendre qu’il soit posé au sol. */
  private chestSpawnLastY: number | null = null;
  /** End-of-match points. Ranking uses this number. No earning formula is defined yet. */
  private scorePoints = 0;
  /** Diamonds in one pack for this Drop. Session loot only, not a wallet credit. */
  private packDiamonds = 1000;
  private basketPoll = 0;
  private announcedLootId = "";
  private podiumSent = false;
  private pickups: Group[] = [];
  /** Ground items grant the drone. Off for the public demo, on for the Montmartre walk. */
  private pickupMode = false;
  /** Seconds left on the item just picked up. Shoes and drones do not stack. */
  private powerLeft = 0;
  private powerKind: "none" | "sprint" | "fly" = "none";
  /** Chest toughness, in blows of a pickaxe of power 1. */
  private chestHits = 4;
  /** PV du coffre · 100 de base, +10 par cran de résistance déjà prévu (météo, nuit, réglage). */
  private chestMaxHp = 100;
  private pickaxePower = 1;
  /** Force de la pioche équipée · PV retirés à chaque coup. */
  private pickaxeForce = 10;
  private pickaxeNear = false;

  // Control primitives
  private inputs: ReturnType<typeof createInputs<typeof GAMEPLAY_INPUTS>> | null = null;
  private cameraRig: ThirdPersonCameraRig | null = null;
  private mover: Mover | null = null;
  private animStateMachine: ReturnType<typeof createMoverAnimStateMachine> | null = null;
  private controlsActive = false;
  private flying = false;
  private postTimer = 0;
  private drone: Drone | null = null;
  private water: Water | null = null;
  private startInDrone = false;
  private overviewDone = false;
  private holdStart: { position: Vector3; steps: number } | null = null;
  /** Horizontal limit from the place origin (m). 0 means the base scene, with no zone. */
  private walkLimit = 0;
  /** Waiting room: on foot only, no city and no chest. */
  private lobby = false;

  /**
   * Initialize the game scene.
   * Returns when space is fully loaded and ready.
   */
  async init() {
    scriptInstance = this;
    // Development only: inspect the running game from the console (window.__ogw).
    if (process.env.NODE_ENV !== "production") (globalThis as any).__ogw = this;

    // Create space - returns when fully loaded
    // The place built by the web app (IndexedDB, same site); without one, just the base scene.
    const params = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
    this.lobby = params?.get("view") === "lobby";
    const cleanTitle = (value: string | null, max: number) =>
      (value ?? "").replace(/[<>&]/g, "").trim().slice(0, max);
    if (!this.lobby) {
      setZoneIntro({
        creator: cleanTitle(params?.get("creator") ?? null, 40),
        zone: cleanTitle(params?.get("zone") ?? null, 80),
      });
    }
    const lobbyTheme = this.lobby ? selectLobbyTheme(params?.get("theme")) : null;
    const place = this.lobby ? null : await loadCurrentPlace();
    this.chestRoofs = place?.meta.chestRoofs ?? null;
    const metaRadius = place?.meta.radius_m;
    this.placeRadiusM =
      typeof metaRadius === "number" && metaRadius > 0 ? metaRadius : 100;
    if (!place && !this.lobby) console.info("[world] no place saved yet: build one in the web app first");
    const { space, reveal } = await createGame({
      baseUrl: BASE_PATH,
      place,
      lobby: lobbyTheme,
      avatar: params?.get("avatar"),
    });
    if (this.lobby) setLobby(true);
    this.space = space;

    // Components are immediately available after await
    this._player = this.space.components.byId("player") as AvatarComponent;

    if (!this._player) {
      console.warn("[Game] Player avatar not found");
      return;
    }
    this.attachPlayerLevelBadge();

    // Input system
    this.inputs = createInputs(GAMEPLAY_INPUTS);

    // Drone for fly mode (hidden until F)
    this.drone = createDrone();
    this.space.add(this.drone.object);

    // Animated water for the place's rivers and lakes
    this.water = createWater(place?.meta.water ?? [], `${BASE_PATH}/engine-assets`);
    this.space.add(this.water.object);
    this.startInDrone = !!place && place.meta.start !== "walk";
    this.pickupMode = typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("pickup") === "1";
    setPickupMode(this.pickupMode);
    // Jour/nuit · toujours depuis l’URL (bridge → HUD RN).
    if (typeof window !== "undefined") {
      const qWeather = new URLSearchParams(window.location.search);
      const wx = (qWeather.get("wx") ?? "").trim();
      const night = qWeather.get("night") === "1";
      const wxState =
        wx === "pluie" || wx === "brouillard" || wx === "neige" || wx === "soleil"
          ? (wx as "soleil" | "pluie" | "brouillard" | "neige")
          : null;
      setDayNight({ isNight: night, weatherState: wxState });
    }
    if (this.pickupMode && typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search);
      const hits = Number(q.get("chestHits"));
      const power = Number(q.get("pickPower"));
      // Météo Trosor · wx/night (indépendant du drone loot).
      const wx = (q.get("wx") ?? "").trim();
      const night = q.get("night") === "1";
      let weatherHits = Number.isFinite(hits) && hits >= 1 ? Math.round(hits) : 4;
      if (wx === "pluie" || wx === "brouillard" || wx === "neige") {
        weatherHits += 1;
      }
      if (night) weatherHits += 1;
      this.chestHits = Math.max(1, weatherHits);
      this.chestMaxHp = 100 + Math.max(0, this.chestHits - 4) * 10;
      this.pickaxePower = Number.isFinite(power) && power >= 1 ? Math.round(power) : 1;
      const spectator = q.get("spectator") === "1";
      setPickaxe({
        pickaxe: !spectator,
        pickaxePower: this.pickaxePower,
        pickaxeBlowsLeft: this.blowsNeeded(),
        pickaxeNear: false,
      });
      const raw = q.get("player") ?? "";
      const clean = raw.replace(/[<>&]/g, "").trim().slice(0, 40);
      this.breakerName = clean || "Joueur";
      this.breakerUsername = (q.get("user") ?? "").replace(/[<>&]/g, "").trim().slice(0, 40);
      this.dropId = (q.get("drop") ?? "").replace(/[<>&]/g, "").trim().slice(0, 80);
      const diamonds = Number(q.get("diamonds"));
      if (Number.isFinite(diamonds) && diamonds > 0) this.packDiamonds = Math.min(1_000_000, Math.round(diamonds));
      const wantedInMs = Number(q.get("wantedInMs"));
      this.wantedAt = Date.now() + (Number.isFinite(wantedInMs) ? Math.max(0, wantedInMs) : 0);
    }
    const radius = place?.meta.radius_m;
    this.walkLimit = this.lobby ? 22 : typeof radius === "number" && radius > 0 ? radius * 0.95 : 0;

    // Camera rig

    this.cameraRig = new ThirdPersonCameraRig({
      camera: Camera.current,
      target: this._player,
      distance: 5,
      height: 0,
      collision: true,
      smoothing: 0.15,
      smoothMethod: "orbit",
    });

    // Mover
    this.mover = new Mover({
      body: this._player,
      target: Camera.current,
      movement: {
        speed: SPEED,
        gravity: GRAVITY,
        acceleration: 100,
        deceleration: 50,
        airControl: 1,
        facingMode: "movement",
      },
      jump: {
        height: 5,
        duration: 1,
        maxJumps: 2,
        coyoteTime: Infinity,
        maxFallSpeed: 20,
      },
    });

    // Animation state machine
    this.animStateMachine = createMoverAnimStateMachine({
      body: this._player,
      mover: this.mover,
      defaultBlendTime: 0.1,
      locomotionClips: {
        idle: ANIMS.idle,
        walk: ANIMS.walk,
        run: ANIMS.run,
        sprint: ANIMS.sprint,
      },
      locomotionThresholds: { walk: 0.6, sprint: SPEED * SPRINT_BOOST },
      jump: {
        clip: (ctx) => getJumpClip(ctx.jumpTakeoffState),
        toFallWhen: (ctx) => ctx.finished && !ctx.mover.grounded,
      },
      doubleJump: { clip: ANIMS.jump_double },
      fall: { clip: ANIMS.falling },
      landing: {
        clip: (ctx) =>
          getLandingClip(ctx.jumpTakeoffState, ctx.landingVelocityY),
      },
    });

    // Wire jump input (Space climbs instead while flying)
    this.inputs.Jump.onPerformed(() => {
      if (!this.flying) this.mover?.startJump();
    });
    this.inputs.ToggleFly.onPerformed(() => {
      // Drop Maison · pas de vol libre · uniquement pendant un drone butin actif.
      if (this.pickupMode) {
        if (this.flying) this.setFlyingState(false);
        return;
      }
      this.setFlyingState(!this.flying);
    });

    // Parent iframe OU React Native WebView · world:fly / world:equipment
    if (typeof window !== "undefined") {
      window.addEventListener("message", this.onParentMessage);
      document.addEventListener("message", this.onParentMessage as EventListener);
      if (this.pickupMode) this.bindLootTap();
    }

    // Wait for user to start
    this.setActive(false);

    // Drop Maison (pickup) · toujours à pied. Hors Drop · overview drone si demandé.
    if (this.startInDrone && !this.pickupMode) this.setFlyingState(true);

    // Reveal the scene now that camera and controls are set up
    await reveal();

    // Reset store state
    gameStore.update({
      started: false,
      paused: false,
    });

    // Register space event handlers
    this.cleanup = this.space.use({
      onFixedUpdate: this.onFixedUpdate,
      onUpdate: this.onUpdate,
      onDispose: this.onDispose,
    });
  }

  private onParentMessage = (e: MessageEvent) => {
    let data: unknown = e.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== "object") return;
    const msg = data as {
      type?: string;
      on?: boolean;
      hands?: string | null;
      head?: string | null;
      torso?: string | null;
      feet?: string | null;
      legs?: string | null;
      pickaxePower?: number;
      pickaxeForce?: number;
      players?: RemotePlayerPose[];
      x?: number;
      y?: number;
      lat?: number;
      lng?: number;
    };

    // Inventaire RN → visuel in-game (pioche / casque / plastron / bottes / gants).
    if (msg.type === "trosor:chestOpenResult") {
      const chestId = String((msg as { chestId?: string }).chestId || "");
      const chest = this.chests.find((entry) => entry.id === chestId);
      if (!chest) return;
      const ok = (msg as { ok?: boolean }).ok === true;
      if (!ok) {
        chest.opening = false;
        chest.hp = Math.max(this.pickaxeForce, 1);
        setFoundBanner("Ouverture refusée par le serveur");
        return;
      }
      this.smashChest(
        chest,
        (msg as { loot?: { kind?: string; rankingPoints?: number } }).loot ?? null,
        (msg as { spawned?: { id: string; x: number; y: number; z: number; hp: number } | null }).spawned ??
          null,
      );
      return;
    }

    if (msg.type === "world:equipment") {
      console.info("[Game] world:equipment reçu", {
        hands: msg.hands ?? null,
        head: msg.head ?? null,
        torso: msg.torso ?? null,
        feet: msg.feet ?? null,
        legs: msg.legs ?? null,
      });
      // Puissance de la pioche équipée · plus elle est haute, moins il faut de coups.
      const power = Number(msg.pickaxePower);
      if (Number.isFinite(power) && power >= 1) {
        this.pickaxePower = Math.max(1, Math.round(power));
      }
      const force = Number(msg.pickaxeForce);
      if (Number.isFinite(force) && force >= 1) {
        this.pickaxeForce = Math.max(1, Math.round(force));
      }
      if ((Number.isFinite(power) && power >= 1) || (Number.isFinite(force) && force >= 1)) {
        setPickaxe({
          pickaxe: true,
          pickaxePower: this.pickaxePower,
          pickaxeBlowsLeft: this.blowsNeeded(),
          pickaxeNear: this.pickaxeNear,
        });
      }
      this.applyEquipmentVisual(msg);
      return;
    }

    // Co-joueurs 2D (API drop-players) → avatars 3D.
    if (msg.type === "world:players") {
      this.ensureRemoteAvatarsAttached();
      const others = (Array.isArray(msg.players) ? msg.players : []).filter(
        (player) => player.username !== this.breakerUsername,
      );
      this.remoteAvatars.sync(others);
      return;
    }

    if (msg.type === "trosor:creatorTeleport" && this._player) {
      const lat = Number(msg.lat);
      const lng = Number(msg.lng);
      const originLat = Number(new URLSearchParams(window.location.search).get("lat"));
      const originLon = Number(new URLSearchParams(window.location.search).get("lon"));
      if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(originLat) && Number.isFinite(originLon)) {
        const east = (lng - originLon) * 111320 * Math.cos((originLat * Math.PI) / 180);
        const north = (lat - originLat) * 111320;
        const next = this._player.position.clone();
        next.x = east;
        next.z = -north;
        const body = (this._player as { rigidBody?: { teleport: (pos: typeof next, rot: unknown) => void } }).rigidBody;
        if (body) body.teleport(next, this._player.quaternion);
        else this._player.position.copy(next);
      }
      return;
    }

    if (msg.type !== "world:fly" || !this.controlsActive) return;
    // iframe parent only for fly (évite le bruit RN).
    if (e.source != null && e.source !== window.parent) return;
    // Drop Maison · ignore les toggles parent (vol libre retiré).
    if (this.pickupMode) {
      if (this.flying && msg.on === false) this.setFlyingState(false);
      return;
    }
    const on = typeof msg.on === "boolean" ? msg.on : !this.flying;
    this.setFlyingState(on);
  };

  /**
   * Applique le loadout inventaire Trosor au perso 3D (cycle complet).
   * Équiper → pièces sur bones · déséquiper → clearGearBonePieces + pioche hidden.
   */
  applyEquipmentVisual(loadout: {
    hands?: string | null;
    head?: string | null;
    torso?: string | null;
    feet?: string | null;
    legs?: string | null;
  }) {
    this.pendingEquipment = {
      hands: loadout.hands ?? null,
      head: loadout.head ?? null,
      torso: loadout.torso ?? null,
      feet: loadout.feet ?? null,
      legs: loadout.legs ?? null,
    };
    this.equippedPickaxe = loadout.hands === "pickaxe";
    if (!this._player) {
      console.info("[Game] world:equipment en attente · player pas prêt");
      return;
    }
    // Pioche · bone rightHand (créée une fois, visibility sync).
    if (this.equippedPickaxe && this.pickupMode && !this.heldPickaxe) {
      this.placeHeldPickaxe();
    }
    if (this.heldPickaxe) {
      this.heldPickaxe.visible = this.equippedPickaxe && !this.flying;
    }
    this.syncGearToBones(loadout);
  }

  /** Retire toutes les pièces parentées aux bones (déséquipement). */
  private clearGearBonePieces() {
    for (const mesh of this.gearBonePieces.values()) {
      mesh.parent?.remove(mesh);
    }
    this.gearBonePieces.clear();
  }

  /**
   * Parentage VRM humanoid (scene.base.json · useCpuAnimation: true).
   *
   * | Pièce     | Bone(s)                                      |
   * |-----------|----------------------------------------------|
   * | casque    | head                                         |
   * | manteau   | chest + left/right UpperArm + LowerArm       |
   * | pantalon  | left/right UpperLeg + LowerLeg               |
   * | bottes    | leftFoot / rightFoot                         |
   * | pioche    | rightHand (heldPickaxe, hors de cette map)   |
   *
   * Fit : géométries ~corps VRM + scale catégorie (juste hors peau, pas tonneau).
   * Réf. locale VRM (human ≈1) · head r≈0.11 · chest demi≈0.16 · bras r≈0.045 · jambe r≈0.065.
   */
  /** Scale uniforme par catégorie · après géométrie « near body ». */
  private static readonly GEAR_FIT = {
    helmet: 1.06,
    torso: 1.05,
    sleeve: 1.07,
    pants: 1.06,
    boots: 1.08,
  } as const;

  private syncGearToBones(loadout: {
    hands?: string | null;
    head?: string | null;
    torso?: string | null;
    feet?: string | null;
    legs?: string | null;
  }) {
    this.clearGearBonePieces();
    if (!this._player) return;
    // Classe = GameScript (pas Game) · Game.GEAR_FIT plantait syncGearToBones
    // dès qu’un vêtement était équipé · seule la pioche (hors GEAR_FIT) restait visible.
    const fit = GameScript.GEAR_FIT;

    // 1) Casque · tout kind head.
    if (loadout.head) {
      this.attachGearPiece(
        "helmet",
        "head",
        this.makeHelmetMesh(),
        { x: 0, y: 0.055, z: 0 },
        fit.helmet,
      );
    }

    // 2) Torse · tout item torso.
    if (loadout.torso) {
      const coatMat = this.hardenGearMaterial(
        new MeshStandardMaterial({
          color: 0x34d399,
          emissive: 0x065f46,
          emissiveIntensity: 0.1,
          roughness: 0.5,
        }),
      );
      this.attachGearPiece(
        "coatBody",
        "chest",
        this.makeCoatBody(coatMat),
        { x: 0, y: -0.12, z: 0.02 },
        fit.torso,
      );
      this.attachGearPiece(
        "coatLSleeve",
        "leftUpperArm",
        this.makeSleeve(coatMat, 0.28),
        { x: 0, y: -0.14, z: 0 },
        fit.sleeve,
      );
      this.attachGearPiece(
        "coatRSleeve",
        "rightUpperArm",
        this.makeSleeve(coatMat, 0.28),
        { x: 0, y: -0.14, z: 0 },
        fit.sleeve,
      );
      this.attachGearPiece(
        "coatLFore",
        "leftLowerArm",
        this.makeSleeve(coatMat, 0.22),
        { x: 0, y: -0.1, z: 0 },
        fit.sleeve,
      );
      this.attachGearPiece(
        "coatRFore",
        "rightLowerArm",
        this.makeSleeve(coatMat, 0.22),
        { x: 0, y: -0.1, z: 0 },
        fit.sleeve,
      );
    }

    // 3) Pantalon · tout item legs.
    if (loadout.legs) {
      const pantsMat = this.hardenGearMaterial(
        new MeshStandardMaterial({
          color: 0xa78bfa,
          emissive: 0x4c1d95,
          emissiveIntensity: 0.1,
          roughness: 0.58,
        }),
      );
      this.attachGearPiece(
        "pantsWaist",
        "hips",
        this.makePantsWaist(pantsMat),
        { x: 0, y: -0.02, z: 0 },
        fit.pants,
      );
      this.attachGearPiece(
        "pantsL",
        "leftUpperLeg",
        this.makeLimbTube(pantsMat, 0.072, 0.4),
        { x: 0, y: -0.2, z: 0 },
        fit.pants,
      );
      this.attachGearPiece(
        "pantsR",
        "rightUpperLeg",
        this.makeLimbTube(pantsMat, 0.072, 0.4),
        { x: 0, y: -0.2, z: 0 },
        fit.pants,
      );
      this.attachGearPiece(
        "pantsLLow",
        "leftLowerLeg",
        this.makeLimbTube(pantsMat, 0.058, 0.36),
        { x: 0, y: -0.18, z: 0 },
        fit.pants,
      );
      this.attachGearPiece(
        "pantsRLow",
        "rightLowerLeg",
        this.makeLimbTube(pantsMat, 0.058, 0.36),
        { x: 0, y: -0.18, z: 0 },
        fit.pants,
      );
    }

    // 4) Bottes · tout item feet.
    if (loadout.feet) {
      const bootMat = this.hardenGearMaterial(
        new MeshStandardMaterial({
          color: 0x38bdf8,
          emissive: 0x075985,
          emissiveIntensity: 0.1,
          roughness: 0.5,
        }),
      );
      this.attachGearPiece(
        "bootL",
        "leftFoot",
        this.makeBoot(bootMat),
        { x: 0, y: -0.01, z: 0.05 },
        fit.boots,
      );
      this.attachGearPiece(
        "bootR",
        "rightFoot",
        this.makeBoot(bootMat),
        { x: 0, y: -0.01, z: 0.05 },
        fit.boots,
      );
    }
  }

  private resolveBone(name: string): Object3D | null {
    if (!this._player) return null;
    try {
      const bone = this._player.getBone(name as any);
      return bone ?? null;
    } catch (err) {
      console.warn("[Game] getBone échoué", name, err);
      return null;
    }
  }

  /**
   * Cause réelle du « transparent » :
   * pas de GLB vêtements · coques primitives trop petites / rentrées dans le
   * mesh VRM (déjà habillé) → peau visible à travers = faux alpha.
   * polygonOffset seul ne suffit pas · il faut une coque opaque HORS du corps.
   */
  private hardenGearMaterial(mat: MeshStandardMaterial): MeshStandardMaterial {
    mat.transparent = false;
    mat.opacity = 1;
    mat.alphaTest = 0;
    mat.depthTest = true;
    mat.depthWrite = true;
    mat.side = DoubleSide;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -4;
    mat.polygonOffsetUnits = -4;
    // Émissif fort = look « fantôme » / semi-transparent.
    if (mat.emissiveIntensity > 0.12) mat.emissiveIntensity = 0.1;
    mat.needsUpdate = true;
    return mat;
  }

  /** Force opaque sur tout matériau (Standard / autre) · arbre complet. */
  private forceOpaqueMaterial(entry: Material) {
    const m = entry as MeshStandardMaterial & {
      transparent?: boolean;
      opacity?: number;
      depthWrite?: boolean;
      depthTest?: boolean;
      alphaTest?: number;
      side?: number;
      needsUpdate?: boolean;
    };
    if (typeof m.transparent === "boolean") m.transparent = false;
    if (typeof m.opacity === "number") m.opacity = 1;
    if (typeof m.alphaTest === "number") m.alphaTest = 0;
    if (typeof m.depthWrite === "boolean") m.depthWrite = true;
    if (typeof m.depthTest === "boolean") m.depthTest = true;
    if ("side" in m) m.side = DoubleSide;
    if (entry instanceof MeshStandardMaterial) {
      this.hardenGearMaterial(entry);
    } else {
      m.needsUpdate = true;
    }
  }

  private finalizeGearMesh(root: Group) {
    root.traverse((obj) => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh) return;
      mesh.renderOrder = 25;
      mesh.frustumCulled = true;
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material];
      for (const entry of mats) {
        if (entry) this.forceOpaqueMaterial(entry);
      }
    });
  }

  private attachGearPiece(
    id: string,
    boneName: string,
    mesh: Group,
    local: { x: number; y: number; z: number },
    fitScale: number,
  ) {
    const bone = this.resolveBone(boneName);
    mesh.position.set(local.x, local.y, local.z);
    mesh.scale.multiplyScalar(fitScale);
    mesh.name = `gear_${id}`;
    this.finalizeGearMesh(mesh);
    if (bone) {
      bone.add(mesh);
    } else {
      console.warn("[Game] bone manquant · skip pièce", boneName, id);
      return;
    }
    this.gearBonePieces.set(id, mesh);
  }

  /** Casque · calotte ~tête VRM (r≈0.11) · juste au-dessus. */
  private makeHelmetMesh(): Group {
    const group = new Group();
    const mat = this.hardenGearMaterial(
      new MeshStandardMaterial({
        color: 0xfbbf24,
        emissive: 0xb45309,
        emissiveIntensity: 0.1,
        roughness: 0.42,
        metalness: 0.22,
      }),
    );
    const dome = new Mesh(
      new SphereGeometry(0.132, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52),
      mat,
    );
    dome.position.y = 0.045;
    const brim = new Mesh(
      new BoxGeometry(0.22, 0.022, 0.085),
      this.hardenGearMaterial(
        new MeshStandardMaterial({
          color: 0xf59e0b,
          emissive: 0xb45309,
          emissiveIntensity: 0.08,
          roughness: 0.5,
        }),
      ),
    );
    brim.position.set(0, 0.012, 0.09);
    const leftEar = new Mesh(new BoxGeometry(0.022, 0.065, 0.065), mat);
    leftEar.position.set(-0.12, -0.01, 0);
    const rightEar = new Mesh(new BoxGeometry(0.022, 0.065, 0.065), mat);
    rightEar.position.set(0.12, -0.01, 0);
    group.add(dome, brim, leftEar, rightEar);
    return group;
  }

  /** Plastron · épouse le thorax (demi-largeur cible ≈0.17–0.19 après fit). */
  private makeCoatBody(mat: MeshStandardMaterial): Group {
    const group = new Group();
    const chest = new Mesh(new CylinderGeometry(0.135, 0.118, 0.24, 16), mat);
    // Z un peu moins plat que l’original (0.72) · sans tonneau (1.05).
    chest.scale.set(1.38, 1, 0.82);
    chest.position.y = 0.09;
    const belly = new Mesh(new CylinderGeometry(0.118, 0.13, 0.22, 16), mat);
    belly.scale.set(1.3, 1, 0.8);
    belly.position.y = -0.11;
    const hem = new Mesh(new CylinderGeometry(0.132, 0.138, 0.07, 16), mat);
    hem.scale.set(1.32, 1, 0.82);
    hem.position.y = -0.24;
    const collar = new Mesh(new CylinderGeometry(0.075, 0.085, 0.045, 12), mat);
    collar.scale.set(1.22, 1, 0.9);
    collar.position.set(0, 0.22, 0.015);
    group.add(chest, belly, hem, collar);
    return group;
  }

  /** Manches · r≈0.055–0.058 (bras VRM ≈0.045). */
  private makeSleeve(mat: MeshStandardMaterial, length: number): Group {
    const group = new Group();
    group.add(new Mesh(new CylinderGeometry(0.058, 0.052, length, 12), mat));
    return group;
  }

  private makePantsWaist(mat: MeshStandardMaterial): Group {
    const group = new Group();
    const waist = new Mesh(new CylinderGeometry(0.145, 0.155, 0.11, 14), mat);
    waist.scale.set(1.18, 1, 0.85);
    group.add(waist);
    return group;
  }

  /** Tubes jambe · radius déjà proche du limb · pas de ×1.45. */
  private makeLimbTube(mat: MeshStandardMaterial, radius: number, length: number): Group {
    const group = new Group();
    group.add(
      new Mesh(new CylinderGeometry(radius * 0.92, radius, length, 12), mat),
    );
    return group;
  }

  private makeBoot(mat: MeshStandardMaterial): Group {
    const group = new Group();
    const ankle = new Mesh(new CylinderGeometry(0.05, 0.055, 0.09, 10), mat);
    ankle.position.y = 0.03;
    const sole = new Mesh(new BoxGeometry(0.105, 0.036, 0.185), mat);
    sole.position.set(0, -0.015, 0.04);
    const toe = new Mesh(new BoxGeometry(0.095, 0.042, 0.078), mat);
    toe.position.set(0, -0.005, 0.11);
    group.add(ankle, sole, toe);
    return group;
  }

  dispose() {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.onParentMessage);
      document.removeEventListener("message", this.onParentMessage as EventListener);
      this.unbindLootTap();
    }

    this.remoteAvatars.dispose();
    this.remoteAvatarsAttached = false;
    this.clearGearBonePieces();
    if (this.heldPickaxe) {
      this.heldPickaxe.parent?.remove(this.heldPickaxe);
      this.heldPickaxe = null;
    }

    // Clean up space event handlers
    this.cleanup?.();
    this.cleanup = null;

    this.animStateMachine?.dispose();
    this.animStateMachine = null;
    this.mover?.dispose();
    this.mover = null;
    this.cameraRig?.dispose();
    this.cameraRig = null;
    this.inputs?.dispose();
    this.inputs = null;

    // Destroy the space
    this.space?.destroy();
    this.space = null;
    scriptInstance = null;
  }

  private setActive(val: boolean) {
    this.controlsActive = val;
    if (val) {
      this.inputs?.enable();
      this.mover?.reset();
      this.animStateMachine?.forceState("idle");
    } else {
      this.inputs?.disable();
      this.animStateMachine?.forceState("idle");
    }
    if (this.cameraRig) this.cameraRig.active = val;
    if (this.animStateMachine) this.animStateMachine.enabled = val;
  }

  /**
   * Fly mode = drone mode: the avatar is swapped for a drone (same physics body, so it still
   * collides with buildings); gravity off, Space climbs, Shift descends, faster horizontal speed.
   */
  toggleFlying() {
    if (!this.controlsActive) return;
    if (this.pickupMode) {
      // Pendant un butin drone actif · Land seulement. Sinon · pas de vol libre.
      if (this.flying) this.setFlyingState(false);
      return;
    }
    this.setFlyingState(!this.flying);
  }

  /** Consomme 1 charge inventaire · vol `DRONE_LOOT_USE_SECONDS` puis atterrissage auto. */
  activateDroneLoot() {
    if (!this.controlsActive || this.lobby) return;
    if (!this.pickupMode) return;
    if (this.droneCharges <= 0) return;
    this.droneCharges -= 1;
    setDroneCharges(this.droneCharges);
    this.grantPickup("fly");
  }

  private setFlyingState(on: boolean) {
    if (this.flying === on) return;
    if (on && this.lobby) return;
    if (on && this.pickupMode && !(this.powerLeft > 0 && this.powerKind === "fly")) return;
    this.flying = on;
    setFlying(on);
    this.drone?.setActive(on);
    if (this.heldPickaxe) this.heldPickaxe.visible = !on && this.equippedPickaxe;
    // Hide only the model: the camera rig stops aiming at targets whose `visible` is false.
    this._player?.setModelVisible(!on);
    if (this.cameraRig) {
      this.cameraRig.altitudeSmoothing = on ? FLYING_ALTITUDE_SMOOTHING : CAMERA_ALTITUDE_SMOOTHING;
      // Drone: camera further back for an overview; on foot: close third-person view.
      this.cameraRig.maxZoom = on ? 40 : 10;
      this.cameraRig.setZoom(on ? DRONE_CAMERA_DISTANCE : 5);
    }
    if (!this.mover) return;
    this.mover.gravity = on ? 0 : GRAVITY;
    const v = this.mover.velocity;
    v.y = 0;
    this.mover.setVelocity(v);
  }

  /**
   * When the game runs inside an iframe (the opengeoworld web app), tell the parent page where the player is,
   * where the camera looks and whether we fly, so it can draw a minimap.
   * Model frame: metres, Y up, X east, -Z north.
   */
  private postPosition(dt: number) {
    if (typeof window === "undefined" || window.parent === window || !this._player) return;
    this.postTimer += dt;
    if (this.postTimer < POSITION_POST_INTERVAL) return;
    this.postTimer = 0;
    const p = this._player.position;
    const cam = Camera.current;
    let heading = 0; // degrees clockwise from north (-Z)
    if (cam) {
      const dir = cam.getWorldDirection(new Vector3());
      heading = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI;
    }
    window.parent.postMessage(
      { type: "world:player", x: p.x, y: p.y, z: p.z, heading, flying: this.flying },
      "*",
    );
  }

  start() {
    if (!this.space) return;

    this.setActive(true);
    setStarted(true);
    this.placeChest();
    this.placePickups();
    this.placeHeldPickaxe();
    // Resync loadout (message RN peut arriver avant start / avant player ready).
    if (this.pendingEquipment) {
      this.applyEquipmentVisual(this.pendingEquipment);
    }
    try {
      window.parent?.postMessage({ type: "world:ready" }, "*");
    } catch {
      /* hors iframe */
    }
    // Resync jour/nuit vers le HUD RN après ready.
    setDayNight({
      isNight: gameStore.state.isNight,
      weatherState: gameStore.state.weatherState,
    });
    this.space.start();
    // Drone start: once the camera is live (starting resets its distance), set the overview:
    // camera behind and above the drone, looking down onto the place.
    if (this.startInDrone && !this.overviewDone && this.cameraRig) {
      this.overviewDone = true;
      const s = this.cameraRig.saveState();
      s.spherical.phi = s.targetSpherical.phi = DRONE_START_PHI;
      s.spherical.radius = s.targetSpherical.radius = DRONE_CAMERA_DISTANCE;
      s.currentZoom = DRONE_CAMERA_DISTANCE;
      this.cameraRig.loadState(s);
      // The first physics steps after starting pull the body down by a variable amount (tens of
      // metres): hold the drone at its start position for a few steps.
      this.holdStart = { position: this._player!.position.clone(), steps: 20 };
    }
  }

  togglePause() {
    if (!this.space) return;

    const currentPaused = gameStore.state.paused;

    if (currentPaused) {
      // Resume
      this.setActive(true);
      this.space.start();
      setPaused(false);
    } else {
      // Pause
      this.setActive(false);
      this.space.stop();
      setPaused(true);
    }
  }

  // Called on fixed timestep for physics (via space.use)
  onFixedUpdate = (dt: number) => {
    if (!this.controlsActive || !this.inputs || !this.mover) return;

    if (this.holdStart && this._player) {
      (this._player as any).rigidBody?.teleport(this.holdStart.position, this._player.quaternion);
      if (--this.holdStart.steps <= 0) this.holdStart = null;
      return;
    }

    this.inputs.update(dt);

    if (this.powerLeft > 0) {
      this.powerLeft = Math.max(0, this.powerLeft - dt);
      const shown = Math.ceil(this.powerLeft);
      if (shown !== gameStore.state.powerSeconds || (shown === 0 && this.powerKind !== "none")) {
        if (this.powerLeft === 0) this.powerKind = "none";
        setGroundPower(shown, this.powerKind);
      }
      if (this.powerLeft === 0 && this.flying) this.setFlyingState(false);
    }

    const moveDir = this.inputs.Move.readValue();
    const shift = this.inputs.Sprint.isPressed;
    const sprinting = (this.powerKind === "sprint" && this.powerLeft > 0) || shift;
    const speed = this.flying ? SPEED * FLY_BOOST : sprinting ? SPEED * SPRINT_BOOST : SPEED;

    const lookDelta = this.inputs.Look.readValue();
    const zoomDelta = this.inputs.Zoom.readValue();

    this.cameraRig?.rotate(lookDelta.x, lookDelta.y);
    this.cameraRig?.zoom(zoomDelta * 0.1);
    this.mover.move(moveDir.x, moveDir.y, speed);

    if (this.flying) {
      // Gravity is off: we set the climb rate ourselves (per step, like the mover's x/z).
      const climb = (this.inputs.Jump.isPressed ? 1 : 0) - (shift ? 1 : 0);
      const v = this.mover.velocity;
      v.y = climb * FLY_VERTICAL_SPEED * dt;
      this.mover.setVelocity(v);
    } else if (this.inputs.Jump.wasJustPressed) {
      this.mover.startJump();
    }

    this.mover.update(dt);
    this.stayInsideZone();
    // Hovering holds idle; otherwise the usual locomotion/air states.
    if (this.flying && !this.mover.isMoving) this.animStateMachine?.forceState("idle");
    else this.animStateMachine?.update(dt);
  };

  /** Soft stop before the terrain ends. The view stays the walk. */
  private stayInsideZone() {
    const limit = this.walkLimit;
    const player = this._player;
    const mover = this.mover;
    if (!limit || !player || !mover) return;
    const p = player.position;
    const dist = Math.hypot(p.x, p.z);
    if (dist <= limit || dist === 0) return;
    const scale = limit / dist;
    const next = p.clone();
    next.x *= scale;
    next.z *= scale;
    const body = (player as { rigidBody?: { teleport: (pos: Vector3, rot: unknown) => void } }).rigidBody;
    if (body) body.teleport(next, player.quaternion);
    else player.position.copy(next);
    const v = mover.velocity;
    const ox = p.x / dist;
    const oz = p.z / dist;
    const outward = v.x * ox + v.z * oz;
    if (outward > 0) {
      v.x -= outward * ox;
      v.z -= outward * oz;
      mover.setVelocity(v);
    }
  }

  // Called every frame when game is running (via space.use)
  /** Coups restants affichés · les PV se vident de la force de la pioche. */
  private blowsNeeded(hp = this.chestMaxHp) {
    return Math.max(1, Math.ceil(Math.max(0, hp) / this.pickaxeForce));
  }

  private hitsLeft(chest: { hp: number }) {
    if (chest.hp <= 0) return 0;
    return Math.ceil(chest.hp / this.pickaxeForce);
  }

  private nearestChest() {
    if (!this._player) return null;
    let best: (typeof this.chests)[number] | null = null;
    let bestDistance = CHEST_REACH;
    for (const chest of this.chests) {
      const distance = this._player.position.distanceTo(chest.mesh.position);
      if (distance < bestDistance) {
        best = chest;
        bestDistance = distance;
      }
    }
    return best;
  }

  /**
   * A swing always moves the pickaxe in the hand.
   * The blow counts, and plays the metal hit, when the head comes down next to a chest.
   * It does not pay diamonds.
   */
  swingPickaxe() {
    if (!this.pickupMode || !this.controlsActive || !this._player) return;
    // Pas de coup si la pioche n’est pas équipée (inventaire RN).
    if (!this.equippedPickaxe) return;
    if (this.swingLeft > 0) return;
    this.swingLeft = this.swingDuration;
    this.swingStruck = false;
    this.swingSounded = false;
  }

  /** Raise overhead, then chop down. t goes from 0 at the start to 1 at the rest pose. */
  private swingOffset(t: number): { x: number; z: number } {
    const raiseEnd = 0.4;
    const strikeEnd = 0.58;
    const raiseX = -2.6;
    const raiseZ = 1.05;
    const strikeX = 1.65;
    const strikeZ = -0.2;
    if (t < raiseEnd) {
      const eased = 1 - (1 - t / raiseEnd) ** 2;
      return { x: raiseX * eased, z: raiseZ * eased };
    }
    if (t < strikeEnd) {
      const eased = ((t - raiseEnd) / (strikeEnd - raiseEnd)) ** 2;
      return {
        x: raiseX + (strikeX - raiseX) * eased,
        z: raiseZ + (strikeZ - raiseZ) * eased,
      };
    }
    const eased = (t - strikeEnd) / (1 - strikeEnd);
    const smooth = eased * eased * (3 - 2 * eased);
    return { x: strikeX * (1 - smooth), z: strikeZ * (1 - smooth) };
  }

  /** The hit lands as the pickaxe comes down, only next to a chest. */
  private connectPickaxe() {
    const chest = this.nearestChest();
    if (!chest) {
      if (this.pickaxeNear) {
        this.pickaxeNear = false;
        setPickaxe({ pickaxe: true, pickaxeNear: false });
      }
      return;
    }
    chest.blows += 1;
    chest.hp = Math.max(0, chest.hp - this.pickaxeForce);
    chest.shake = 0.16;
    const needed = this.blowsNeeded();
    const left = this.hitsLeft(chest);
    playChestHit(chest.blows, needed);
    setPickaxe({ pickaxe: true, pickaxeBlowsLeft: left, pickaxeNear: true });
    if (chest.hp > 0) return;
    this.requestChestOpen(chest);
  }

  /** Dernier coup · le butin n’est donné qu’après l’accord du serveur. */
  private requestChestOpen(chest: (typeof this.chests)[number]) {
    if (chest.opening) return;
    chest.opening = true;
    chest.hp = 0;
    try {
      window.parent?.postMessage(
        {
          type: "world:chestOpenRequest",
          dropId: this.dropId || undefined,
          chestId: chest.id,
          wanted: chest.target,
        },
        "*",
      );
    } catch {
      chest.opening = false;
      chest.hp = this.pickaxeForce;
    }
  }

  private announceChestStock() {
    try {
      window.parent?.postMessage(
        {
          type: "world:chestsSeeded",
          dropId: this.dropId || undefined,
          chests: this.chests.map((chest) => ({
            id: chest.id,
            x: chest.mesh.position.x,
            y: chest.mesh.position.y,
            z: chest.mesh.position.z,
            hp: chest.hp,
            wanted: chest.target,
          })),
        },
        "*",
      );
    } catch {
      /* hors iframe */
    }
  }

  /** Last blow: shards + loot packs (diamants · éventuellement drone rare). */
  private smashChest(
    chest: (typeof this.chests)[number],
    serverLoot?: { kind?: string; rankingPoints?: number } | null,
    spawned?: { id: string; x: number; y: number; z: number; hp: number } | null,
  ) {
    const parent = chest.mesh.parent;
    const origin = chest.mesh.position.clone();
    parent?.remove(chest.mesh);
    const chestsBeforeSmash = this.chests.length;
    this.chests = this.chests.filter((entry) => entry !== chest);
    try {
      window.parent?.postMessage(
        {
          type: "world:chestOpened",
          dropId: this.dropId || undefined,
          chest_role: chest.target ? "target" : "point",
        },
        "*",
      );
    } catch {
      /* hors iframe */
    }
    if (!parent) return;
    const material = new MeshStandardMaterial({ color: 0xd4a017, metalness: 0.45, roughness: 0.35 });
    for (let i = 0; i < 8; i += 1) {
      const piece = new Mesh(new BoxGeometry(0.28, 0.16, 0.22), material);
      piece.position.copy(origin);
      parent.add(piece);
      const angle = (i / 8) * Math.PI * 2;
      this.shards.push({
        mesh: piece,
        velocity: new Vector3(Math.cos(angle) * 2.6, 2.4 + (i % 3) * 0.35, Math.sin(angle) * 2.6),
        spin: new Vector3(2 + i * 0.3, 1.2, 1.6),
        life: 1.15,
      });
    }

    if (chest.target) {
      void preloadLootModels().then(() => {
        if (!parent.parent && !parent) return;
        this.spawnLootDrop(parent, origin, {
          kind: "diamonds",
          target: true,
          diamonds: this.packDiamonds,
          offsetX: 0,
          offsetZ: 0,
        });
        setFoundBanner("Diamant · touche pour ramasser");
      });
      void chestsBeforeSmash;
      this.respawnPointChest(parent, origin, spawned);
      return;
    }

    const loot = serverLoot?.kind
      ? {
          kind: serverLoot.kind as "ranking_points" | "drone" | "speed_pct" | "force",
          rankingPoints: serverLoot.rankingPoints,
        }
      : rollPointChestLoot();
    if (loot.kind === "drone") {
      this.spawnLootDrop(parent, origin, {
        kind: "drone",
        target: false,
        diamonds: 0,
        offsetX: 0.55,
        offsetZ: -0.35,
      });
    } else if (loot.kind === "ranking_points") {
      const pts = loot.rankingPoints ?? 0;
      this.scorePoints += pts;
      setFoundBanner(`+${pts} pts classement`);
      // Pont RN · classement mondial (masquer rang profil ≠ retirer du board).
      try {
        window.parent?.postMessage(
          {
            type: "world:rankingPoints",
            points: pts,
            dropId: this.dropId || undefined,
            username: this.breakerUsername || this.breakerName || undefined,
            serverCredited: Boolean(serverLoot?.kind),
          },
          "*",
        );
      } catch {
        /* hors iframe */
      }
    } else {
      setFoundBanner(loot.kind === "speed_pct" ? "Vitesse +10 %" : "Force +10 %");
    }
    void chestsBeforeSmash;
    this.respawnPointChest(parent, origin, spawned);
  }

  private respawnPointChest(
    parent: Object3D,
    from: Vector3,
    spawned?: { id: string; x: number; y: number; z: number; hp: number } | null,
  ) {
    const mesh = this.chestMesh();
    if (spawned) {
      mesh.position.set(spawned.x, spawned.y, spawned.z);
    } else {
      const angle = Math.random() * Math.PI * 2;
      const dist = 10 + Math.random() * 16;
      mesh.position.set(from.x + Math.cos(angle) * dist, from.y, from.z + Math.sin(angle) * dist);
    }
    parent.add(mesh);
    this.chestSeq += 1;
    this.chests.push({
      id: spawned?.id || `local-${this.chestSeq}`,
      mesh,
      target: false,
      blows: 0,
      hp: spawned?.hp || this.chestMaxHp,
      shake: 0,
    });
    if (!spawned) this.announceChestStock();
  }

  private spawnLootDrop(
    parent: Object3D,
    origin: Vector3,
    options: {
      kind: "diamonds" | "drone";
      target: boolean;
      diamonds: number;
      offsetX: number;
      offsetZ: number;
    },
  ) {
    const loot =
      options.kind === "drone" ? this.dronePickup() : this.diamondLootMesh();
    loot.position.set(
      origin.x + options.offsetX,
      origin.y + 0.55,
      origin.z + options.offsetZ,
    );
    loot.userData.groundY = origin.y + 0.05;
    parent.add(loot);
    this.lootDrops.push({
      mesh: loot,
      target: options.target,
      velocityY: 2.8,
      ready: 0.45,
      diamonds: options.diamonds,
      kind: options.kind,
    });
  }

  private diamondLootMesh() {
    const downloaded = makeTargetLootMesh("diamond");
    if (downloaded) return downloaded;
    const diamond = new MeshStandardMaterial({
      color: 0xe8fbff,
      emissive: 0x7dd3fc,
      emissiveIntensity: 0.45,
      metalness: 0.2,
      roughness: 0.15,
    });
    const loot = new Group();
    const stones: [number, number, number, number][] = [
      [0, 0.22, 0, 0.16],
      [0.16, 0.12, 0.04, 0.1],
      [-0.14, 0.14, 0.08, 0.11],
      [0.05, 0.28, -0.12, 0.08],
      [-0.06, 0.1, -0.14, 0.09],
      [0.18, 0.2, -0.08, 0.07],
      [-0.16, 0.24, -0.02, 0.07],
    ];
    for (const [x, y, z, size] of stones) {
      const gem = new Mesh(new OctahedronGeometry(size), diamond);
      gem.position.set(x, y, z);
      gem.rotation.y = x * 4;
      loot.add(gem);
    }
    return loot;
  }

  /**
   * The creator chest is the last one that ends the hunt.
   * The podium stays up while the session is still open. Points order the places.
   */
  private openPodium() {
    if (this.podiumSent) return;
    this.podiumSent = true;
    const username = this.breakerUsername || this.breakerName;
    const entries = [{
      username,
      displayName: this.breakerName,
      points: this.scorePoints,
    }].sort((a, b) => b.points - a.points || a.username.localeCompare(b.username))
      .map((player, index) => ({ place: index + 1, name: player.displayName, points: player.points }));
    setPodium(entries);
    if (!this.dropId) return;
    void fetch(`/api/drop-podium?drop=${encodeURIComponent(this.dropId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        players: [{ username, displayName: this.breakerName, points: this.scorePoints }],
      }),
    }).catch(() => undefined);
  }

  /** One short line at the top. The basket keeps the pack. */
  private announceLoot(name: string, diamonds: number, id: string) {
    if (!id || this.announcedLootId === id) return;
    this.announcedLootId = id;
    const amount = diamonds.toLocaleString("fr-FR");
    setFoundBanner(`${name} · +${amount} 💎`);
  }

  /** The pack is session loot. It does not credit a wallet. */
  private collectDiamondPack(diamonds: number) {
    const name = this.breakerName || "Joueur";
    const entry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      diamonds,
      kind: "diamonds" as const,
    };
    setBasket([...gameStore.state.basket, entry]);
    this.announceLoot(name, diamonds, entry.id);
    this.postBasketEntry(entry);
    try {
      window.parent?.postMessage(
        { type: "world:lootPicked", dropId: this.dropId || undefined, loot_kind: "diamonds" },
        "*",
      );
    } catch {
      /* hors iframe */
    }
  }

  private collectDroneLoot() {
    this.droneCharges += 1;
    setDroneCharges(this.droneCharges);
    const name = this.breakerName || "Joueur";
    const entry = {
      id: `drone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${name} · Drone`,
      diamonds: 0,
      kind: "drone" as const,
    };
    setBasket([...gameStore.state.basket, entry]);
    setFoundBanner(`Drone +${this.droneCharges} · clic pour voler`);
    this.postBasketEntry(entry);
    try {
      window.parent?.postMessage(
        { type: "world:lootPicked", dropId: this.dropId || undefined, loot_kind: "drone" },
        "*",
      );
    } catch {
      /* hors iframe */
    }
  }

  private postBasketEntry(entry: {
    id: string;
    name: string;
    diamonds: number;
    kind?: "diamonds" | "drone";
  }) {
    if (!this.dropId) return;
    void fetch(`/api/drop-basket?drop=${encodeURIComponent(this.dropId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...entry,
        username: this.breakerUsername || entry.name,
      }),
    }).catch(() => undefined);
  }

  private pollBasket(dt: number) {
    if (!this.dropId) return;
    this.basketPoll -= dt;
    if (this.basketPoll > 0) return;
    this.basketPoll = 2;
    const dropId = this.dropId;
    void fetch(`/api/drop-basket?drop=${encodeURIComponent(dropId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((rows: { id?: string; name?: string; diamonds?: number; kind?: string }[] | null) => {
        if (!Array.isArray(rows) || this.dropId !== dropId) return;
        const basket = rows.flatMap((row) => {
          const id = String(row.id ?? "");
          const name = String(row.name ?? "").slice(0, 40);
          const diamonds = Number(row.diamonds);
          const kind = row.kind === "drone" ? ("drone" as const) : ("diamonds" as const);
          if (!id || !name || !Number.isFinite(diamonds)) return [];
          return [{ id, name, diamonds, kind }];
        });
        if (basket.length < gameStore.state.basket.length) return;
        setBasket(basket);
        const latest = basket[basket.length - 1];
        if (latest?.kind === "diamonds") {
          this.announceLoot(latest.name, latest.diamonds, latest.id);
        }
      })
      .catch(() => undefined);
  }

  /** Gold chest a few metres east of the spawn. Public demo only. */
  private placeChest() {
    if (this.pickupMode) {
      this.placeDropChests();
      return;
    }
    if (this.chest || !this._player?.parent) return;
    const mesh = this.chestMesh();
    mesh.position.copy(this._player.position);
    if (this.flying) mesh.position.y -= DRONE_START_HEIGHT;
    mesh.position.x += 8;
    mesh.position.y += 0.35;
    this._player.parent.add(mesh);
    this.chest = mesh;
    setChestFound(false);
  }

  /** Coffres de points · 3 / 7 / 14 selon le rayon URL · mesh pirate préchargé. */
  private placeDropChests() {
    if (!this._player?.parent) {
      if (this.chestSpawnTries < 20) {
        this.chestSpawnTries += 1;
        setTimeout(() => this.placeDropChests(), 150);
      }
      return;
    }
    const settledY = this._player.position.y;
    if (
      this.chestSpawnTries < 20 &&
      (this.chestSpawnLastY === null || Math.abs(settledY - this.chestSpawnLastY) > 0.02)
    ) {
      this.chestSpawnLastY = settledY;
      this.chestSpawnTries += 1;
      setTimeout(() => this.placeDropChests(), 150);
      return;
    }
    if (this.chests.length > 0) return;
    const origin = this._player.position;
    const radius = this.resolveChestRadiusM();
    const count = pointChestCountForRadius(radius);
    let spots = this.chestRoofs
      ? this.pickRoofSpots(this.chestRoofs, origin, count)
      : this.ringChestSpots(origin, count);
    if (this.wantsFrontChest()) {
      const front = this.frontChestSpot();
      spots = [
        front,
        ...spots.filter(
          (spot) => Math.hypot(spot.x - front.x, spot.z - front.z) > 4,
        ),
      ].slice(0, count);
    }
    if (spots.length === 0) return;
    void Promise.all([preloadPirateChest(), preloadLootModels()]).then(() => {
      if (this.chests.length > 0 || !this._player?.parent) return;
      this.spawnPointChests(spots);
    });
  }

  private spawnPointChests(spots: { x: number; y: number; z: number }[]) {
    spots.forEach((spot) => {
      const mesh = this.chestMesh();
      mesh.position.set(spot.x, spot.y, spot.z);
      this._player?.parent?.add(mesh);
      this.chestSeq += 1;
      this.chests.push({
        id: `pc-${this.chestSeq}`,
        mesh,
        target: false,
        blows: 0,
        hp: this.chestMaxHp,
        shake: 0,
      });
    });
    this.announceChestStock();
    this.maybeSpawnWantedChest();
  }

  /** Coffre cible · apparaît après le délai créateur, sans déplacer les coffres de points. */
  private maybeSpawnWantedChest() {
    if (!this.pickupMode || this.wantedSpawned || !this._player?.parent) return;
    if (Date.now() < this.wantedAt) return;
    const origin = this._player.position;
    const spot = this.ringChestSpots(origin, 1)[0];
    if (!spot) return;
    const mesh = this.chestMesh();
    mesh.position.set(spot.x, origin.y, spot.z);
    this._player.parent.add(mesh);
    this.chests.push({
      id: "wanted-1",
      mesh,
      target: true,
      blows: 0,
      hp: this.chestMaxHp,
      shake: 0,
    });
    this.wantedSpawned = true;
    this.announceChestStock();
  }

  private bindLootTap() {
    if (this.lootTapBound || typeof window === "undefined") return;
    this.lootTapBound = true;
    window.addEventListener("pointerdown", this.onLootPointerDown);
    window.addEventListener("pointerup", this.onLootPointerUp);
  }

  private unbindLootTap() {
    if (!this.lootTapBound || typeof window === "undefined") return;
    this.lootTapBound = false;
    window.removeEventListener("pointerdown", this.onLootPointerDown);
    window.removeEventListener("pointerup", this.onLootPointerUp);
  }

  private onLootPointerDown = (event: PointerEvent) => {
    this.lootPointer = { x: event.clientX, y: event.clientY, down: true };
  };

  private onLootPointerUp = (event: PointerEvent) => {
    if (!this.lootPointer.down) return;
    const moved = Math.hypot(event.clientX - this.lootPointer.x, event.clientY - this.lootPointer.y);
    this.lootPointer.down = false;
    if (moved > 14) return;
    this.tryTapLoot(event.clientX, event.clientY);
  };

  /** Ramasse le diamant au sol si le tap le touche et que le joueur est à portée. */
  private tryTapLoot(clientX: number, clientY: number) {
    if (!this.pickupMode || !this._player) return;
    const camera = Camera.current;
    const canvas = document.querySelector("canvas");
    if (!camera || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.lootNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.lootRay.setFromCamera(this.lootNdc, camera);
    const diamonds = this.lootDrops.filter((drop) => drop.kind === "diamonds" && drop.target);
    const hits = this.lootRay.intersectObjects(
      diamonds.map((drop) => drop.mesh),
      true,
    );
    const hit = hits[0]?.object;
    if (!hit) return;
    const index = this.lootDrops.findIndex((drop) => {
      let node: Object3D | null = hit;
      while (node) {
        if (node === drop.mesh) return true;
        node = node.parent;
      }
      return false;
    });
    if (index < 0) return;
    const drop = this.lootDrops[index];
    if (this._player.position.distanceTo(drop.mesh.position) > 4.2) return;
    drop.mesh.parent?.remove(drop.mesh);
    this.lootDrops.splice(index, 1);
    this.collectDiamondPack(drop.diamonds);
    this.openPodium();
  }

  /** Sentier Fond-Fenouillet (`map_demo_maison`) · aussi `dev_seed_maison` si ouvert. */
  private wantsFrontChest() {
    return this.dropId === "map_demo_maison" || this.dropId === "dev_seed_maison";
  }

  /** 1,5 m devant le personnage, au sol, pour voir le coffre dès l’arrivée. */
  private frontChestSpot() {
    const player = this._player!;
    const forward = new Vector3(0, 0, -1).applyQuaternion(player.quaternion);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
    forward.normalize();
    return {
      x: player.position.x + forward.x * 1.5,
      y: player.position.y,
      z: player.position.z + forward.z * 1.5,
    };
  }

  /** URL monde, sinon rayon du lieu. `Number(null)` vaut 0 · ne pas le prendre pour 100 m. */
  private resolveChestRadiusM() {
    const raw =
      typeof window === "undefined"
        ? NaN
        : Number(new URLSearchParams(window.location.search).get("radius"));
    if (Number.isFinite(raw) && raw >= 100) return raw;
    return this.placeRadiusM > 0 ? this.placeRadiusM : 100;
  }

  private ringChestSpots(
    origin: { x: number; y: number; z: number },
    count: number,
  ) {
    const radius = this.resolveChestRadiusM();
    const minDist = Math.max(10, Math.min(14, radius * 0.07));
    const step = Math.max(4, Math.min(6, radius * 0.03));
    const maxDist = Math.max(minDist, radius * 0.35);
    const spots: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2;
      const dist = Math.min(maxDist, minDist + (i % 5) * step);
      spots.push({
        x: origin.x + Math.cos(angle) * dist,
        y: origin.y + 0.35,
        z: origin.z + Math.sin(angle) * dist,
      });
    }
    return spots;
  }

  /** Up to three roofs, spread apart, already filtered to a single jump from a ledge. */
  private pickRoofSpots(
    roofs: { x: number; y: number; z: number }[],
    origin: { x: number; z: number },
    want = 3,
  ) {
    const limit = this.walkLimit;
    const pool = roofs.filter((roof) => {
      if (!(limit > 0)) return true;
      return Math.hypot(roof.x - origin.x, roof.z - origin.z) <= limit;
    });
    const ranked = [...pool].sort((a, b) => {
      const da = Math.hypot(a.x - origin.x, a.z - origin.z);
      const db = Math.hypot(b.x - origin.x, b.z - origin.z);
      return da - db;
    });
    const chosen: { x: number; y: number; z: number }[] = [];
    for (const roof of ranked) {
      if (chosen.some((spot) => Math.hypot(spot.x - roof.x, spot.z - roof.z) < 10)) continue;
      chosen.push({ x: roof.x, y: roof.y + 0.35, z: roof.z });
      if (chosen.length === want) break;
    }
    if (chosen.length < want) {
      return [
        ...chosen,
        ...this.ringChestSpots(
          { x: origin.x, y: chosen[0]?.y ?? 0.35, z: origin.z },
          want - chosen.length,
        ),
      ];
    }
    return chosen;
  }

  /** GLB pirate (Quaternius) · fallback procédural dans `pirate-chest.ts`. */
  private chestMesh() {
    void preloadPirateChest();
    void preloadLootModels();
    return makePirateChestMesh();
  }

  /** A wooden handle, a metal collar, and two points. Built in metres, grip at the origin. */
  private pickaxeModel() {
    const group = new Group();
    const wood = new MeshStandardMaterial({ color: 0x8a4b1f, roughness: 0.72 });
    const wrap = new MeshStandardMaterial({ color: 0x3f2a1d, roughness: 0.88 });
    const metal = new MeshStandardMaterial({ color: 0xd5dbe3, metalness: 0.75, roughness: 0.28 });
    const handle = new Mesh(new CylinderGeometry(0.02, 0.026, 0.58, 10), wood);
    handle.position.y = 0.2;
    const grip = new Mesh(new CylinderGeometry(0.028, 0.028, 0.11, 10), wrap);
    grip.position.y = 0.02;
    const collar = new Mesh(new CylinderGeometry(0.032, 0.028, 0.045, 10), metal);
    collar.position.y = 0.46;
    const eye = new Mesh(new CylinderGeometry(0.042, 0.042, 0.06, 10), metal);
    eye.rotation.z = Math.PI / 2;
    eye.position.y = 0.5;
    const point = new Mesh(new ConeGeometry(0.042, 0.24, 8), metal);
    point.rotation.z = Math.PI / 2;
    point.position.set(0.15, 0.5, 0);
    const heel = new Mesh(new ConeGeometry(0.036, 0.14, 8), metal);
    heel.rotation.z = -Math.PI / 2;
    heel.position.set(-0.09, 0.5, 0);
    group.add(handle, grip, collar, eye, point, heel);
    return group;
  }

  /**
   * The pickaxe is in the right hand from the start. The button only swings it.
   * The hand bone needs CPU animation, which the player avatar already uses.
   * If that bone is missing, the same model stays on the body so the tool is still visible.
   */
  private placeHeldPickaxe() {
    if (!this.pickupMode || !this._player || this.heldPickaxe) return;
    const group = this.pickaxeModel();
    // Masquée tant que l’inventaire n’équipe pas une pioche (sync world:equipment).
    group.visible = this.equippedPickaxe;
    let hand: { add: (child: Group) => void } | null = null;
    try {
      hand = this._player.getBone("rightHand");
    } catch {
      hand = null;
    }
    if (hand) {
      this.pickaxeRestZ = 0.35;
      // The hand bone is the wrist. The palm and the fingers are along local -X.
      group.position.set(-0.08, 0, 0.01);
      group.rotation.set(this.pickaxeRestX, 0.15, this.pickaxeRestZ);
      hand.add(group);
    } else {
      this.pickaxeRestZ = -0.55;
      group.position.set(0.32, 0.85, 0.2);
      group.rotation.set(this.pickaxeRestX, 0, this.pickaxeRestZ);
      this._player.add(group);
    }
    this.heldPickaxe = group;
    this.bindSwingBones();
  }

  /** VRM bones. The mixer writes the walk pose first; these offsets are applied just after. */
  private bindSwingBones() {
    if (this.swingBonesBound || !this._player) return;
    const names = [
      "hips",
      "spine",
      "chest",
      "rightShoulder",
      "rightUpperArm",
      "rightLowerArm",
      "rightHand",
      "leftShoulder",
      "leftUpperArm",
    ] as const;
    for (const name of names) {
      try {
        const bone = this._player.getBone(name);
        if (bone) this.swingBones[name] = bone;
      } catch {
        return;
      }
    }
    try {
      this._player.onMixerUpdate(() => this.applyBodySwing());
    } catch {
      return;
    }
    this.swingBonesBound = true;
  }

  private sameQuat(a: Quaternion, b: Quaternion) {
    return Math.abs(Math.abs(a.dot(b)) - 1) < 1e-4;
  }

  /** Put back the pose written by the walk animation after the last swing frame. */
  private restoreSwingBones() {
    for (const [bone, applied] of this.swingApplied) {
      if (!this.sameQuat(bone.quaternion, applied)) continue;
      const base = this.swingBase.get(bone);
      if (base) bone.quaternion.copy(base);
    }
    this.swingBase.clear();
    this.swingApplied.clear();
  }

  /** The mixer pose for this frame, even if the previous swing offset is still on the bone. */
  private mixerPose(bone: Object3D): Quaternion {
    const applied = this.swingApplied.get(bone);
    if (applied && this.sameQuat(bone.quaternion, applied)) {
      const base = this.swingBase.get(bone);
      if (base) return base;
    }
    const base = bone.quaternion.clone();
    this.swingBase.set(bone, base);
    return base;
  }

  private applyBodySwing() {
    if (!this.pickupMode || this.flying || this.swingLeft <= 0) {
      this.restoreSwingBones();
      return;
    }
    const t = 1 - this.swingLeft / this.swingDuration;
    const pose = this.bodySwing(t);
    for (const name of Object.keys(pose)) {
      const bone = this.swingBones[name];
      const rot = pose[name];
      if (!bone || !rot) continue;
      const base = this.mixerPose(bone);
      this.swingEuler.set(rot.x ?? 0, rot.y ?? 0, rot.z ?? 0, "YXZ");
      const settle = Math.min(1, t / 0.16, (1 - t) / 0.18);
      if (name.startsWith("right")) {
        this.swingQuat.setFromEuler(this.swingEuler);
        bone.quaternion.copy(base).slerp(this.swingQuat, settle);
      } else {
        const weight = Math.min(1, t / 0.16, (1 - t) / 0.18);
        this.swingEuler.set((rot.x ?? 0) * weight, (rot.y ?? 0) * weight, (rot.z ?? 0) * weight, "YXZ");
        bone.quaternion.copy(base);
        this.swingQuat.setFromEuler(this.swingEuler);
        bone.quaternion.multiply(this.swingQuat);
      }
      this.swingApplied.set(bone, bone.quaternion.clone());
    }
  }

  /**
   * The right arm is replaced for the swing: Z lifts it from the T-pose, X brings it forward.
   * The torso only turns and leans. No twist along the arm.
   */
  private bodySwing(t: number): Record<string, { x?: number; y?: number; z?: number }> {
    const ready = {
      spine: { x: 0, y: 0 },
      chest: { x: 0, y: 0 },
      rightShoulder: { x: 0.15, z: 0.35 },
      rightUpperArm: { x: 0.25, z: 0.7 },
      rightLowerArm: { z: -0.45 },
      rightHand: { x: 0.1 },
    };
    const raised = {
      spine: { x: -0.12, y: -0.35 },
      chest: { x: -0.1, y: -0.28 },
      rightShoulder: { x: -0.35, z: -1.15 },
      rightUpperArm: { x: -0.45, z: -0.95 },
      rightLowerArm: { z: -1.2 },
      rightHand: { x: -0.75 },
    };
    const struck = {
      spine: { x: 0.28, y: 0.3 },
      chest: { x: 0.22, y: 0.25 },
      rightShoulder: { x: 0.85, z: 0.45 },
      rightUpperArm: { x: 1.15, z: 0.65 },
      rightLowerArm: { z: -0.2 },
      rightHand: { x: 0.9 },
    };
    const raiseEnd = 0.46;
    const strikeEnd = 0.64;
    if (t < raiseEnd) return this.lerpPose(ready, raised, 1 - (1 - t / raiseEnd) ** 2);
    if (t < strikeEnd) {
      return this.lerpPose(raised, struck, ((t - raiseEnd) / (strikeEnd - raiseEnd)) ** 2);
    }
    const recover = (t - strikeEnd) / (1 - strikeEnd);
    return this.lerpPose(struck, ready, recover * recover * (3 - 2 * recover));
  }

  private lerpPose(
    from: Record<string, { x?: number; y?: number; z?: number }>,
    to: Record<string, { x?: number; y?: number; z?: number }>,
    u: number,
  ): Record<string, { x?: number; y?: number; z?: number }> {
    const pose: Record<string, { x?: number; y?: number; z?: number }> = {};
    for (const name of Object.keys(from)) {
      const a = from[name];
      const b = to[name] ?? {};
      pose[name] = {
        x: (a.x ?? 0) + ((b.x ?? 0) - (a.x ?? 0)) * u,
        y: (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * u,
        z: (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * u,
      };
    }
    return pose;
  }

  /**
   * Chaussures au sol seulement. Le drone n’est plus un pickup libre :
   * il tombe éventuellement à la casse de coffre (butin rare).
   */
  private placePickups() {
    if (!this.pickupMode || !this._player?.parent) return;
    const origin = this._player.position;
    const spots: { kind: "sprint"; x: number; z: number }[] = [
      { kind: "sprint", x: -28, z: 16 },
      { kind: "sprint", x: 16, z: 34 },
    ];
    for (const spot of spots) {
      const mesh = this.shoePickup();
      mesh.position.set(origin.x + spot.x, origin.y + 0.05, origin.z + spot.z);
      mesh.userData.kind = spot.kind;
      mesh.userData.baseY = mesh.position.y;
      mesh.userData.bob = 0.04;
      this._player.parent.add(mesh);
      this.pickups.push(mesh);
    }
  }

  private shoePickup() {
    const group = new Group();
    const sole = new MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 });
    const upper = new MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
    for (const side of [-0.16, 0.16]) {
      const foot = new Mesh(new BoxGeometry(0.34, 0.08, 0.16), sole);
      foot.position.set(side, 0.04, 0);
      const top = new Mesh(new BoxGeometry(0.28, 0.08, 0.12), upper);
      top.position.set(side, 0.1, -0.01);
      group.add(foot, top);
    }
    return group;
  }

  private dronePickup() {
    const group = new Group();
    const body = new Mesh(
      new BoxGeometry(0.22, 0.08, 0.22),
      new MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0c4a6e, roughness: 0.4 }),
    );
    group.add(body);
    const armMat = new MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35 });
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const rotor = new Mesh(new BoxGeometry(0.14, 0.02, 0.04), armMat);
      rotor.position.set(x * 0.2, 0.08, z * 0.2);
      group.add(rotor);
    }
    return group;
  }

  private grantPickup(kind: "sprint" | "fly") {
    const seconds = kind === "fly" ? DRONE_LOOT_USE_SECONDS : SPRINT_PICKUP_SECONDS;
    if (kind === "fly" && this.powerKind === "fly" && this.powerLeft > 0) {
      this.powerLeft += seconds;
    } else {
      this.powerKind = kind;
      this.powerLeft = seconds;
    }
    setGroundPower(Math.ceil(this.powerLeft), kind);
    if (kind === "fly") this.setFlyingState(true);
  }

  private ensureRemoteAvatarsAttached() {
    if (this.remoteAvatarsAttached) return;
    if (!this.space || !this._player) return;
    const groundY = this._player.position.y ?? 0;
    const scale = this._player.scale?.x ?? 0.66;
    // Remotes = AvatarComponent VRM · même offset face que Mover (atan2 + π).
    this.remoteAvatars.attach({
      space: this.space,
      groundY,
      scale: Number.isFinite(scale) && scale > 0 ? scale : 0.66,
      playerVrmUrl: this._player.vrmUrl ?? null,
    });
    this.remoteAvatarsAttached = true;
  }

  private attachPlayerLevelBadge() {
    if (!this.space || this.lobby || typeof window === "undefined") return;
    const raw = Number(new URLSearchParams(window.location.search).get("lvl"));
    const level = Number.isFinite(raw) ? Math.max(1, Math.min(50, Math.round(raw))) : 1;
    const badge = makePlayerBadge(this.breakerName || "Joueur", level);
    if (!badge) return;
    this.space.add(badge);
    this.playerLevelBadge = badge;
    this.syncPlayerLevelBadge();
  }

  private syncPlayerLevelBadge() {
    if (!this.playerLevelBadge || !this._player) return;
    this.playerLevelBadge.visible = !this.flying;
    this.playerLevelBadge.position.set(
      this._player.position.x,
      this._player.position.y + 2.15,
      this._player.position.z,
    );
  }

  onUpdate = (dt: number) => {
    // Sol des remotes · suit le sol du joueur à pied (pas le y drone).
    if (
      this.remoteAvatarsAttached &&
      this._player &&
      this.mover?.grounded &&
      !this.flying
    ) {
      this.remoteAvatars.setGroundY(this._player.position.y);
    }
    this.remoteAvatars.update(dt);
    this.syncPlayerLevelBadge();
    if (this.controlsActive && this.mover) {
      const v = this.mover.velocity;
      updateFootsteps(dt, this.mover.isMoving, this.mover.grounded, this.flying, Math.hypot(v.x, v.z));
    }
    if (!this.pickupMode && this.chest && this._player && !gameStore.state.chestFound) {
      if (this._player.position.distanceTo(this.chest.position) < 1.8) {
        this.chest.parent?.remove(this.chest);
        this.chest = null;
        setChestFound(true);
      }
    }
    if (this.pickupMode && this._player) {
      this.maybeSpawnWantedChest();
      const nearChest = this.nearestChest();
      const near = nearChest !== null;
      if (near !== this.pickaxeNear) {
        this.pickaxeNear = near;
        setPickaxe({
          pickaxe: true,
          pickaxeNear: near,
          pickaxeBlowsLeft: nearChest ? this.hitsLeft(nearChest) : this.blowsNeeded(),
        });
      }
      for (const chest of this.chests) {
        if (chest.shake <= 0) {
          chest.mesh.rotation.z = 0;
          continue;
        }
        chest.shake = Math.max(0, chest.shake - dt);
        const weight = chest.shake / 0.16;
        chest.mesh.rotation.z = Math.sin(weight * 40) * 0.2 * weight;
      }
      if (this.heldPickaxe) {
        let offsetX = 0;
        let offsetZ = 0;
        if (this.swingLeft > 0) {
          this.swingLeft = Math.max(0, this.swingLeft - dt);
          const t = 1 - this.swingLeft / this.swingDuration;
          // Son d’impact à la descente · un peu avant le contact visuel (latence perçue ↓).
          if (!this.swingSounded && t >= 0.5) {
            this.swingSounded = true;
            playPickaxeSwing();
          }
          if (!this.swingStruck && t >= 0.64) {
            this.swingStruck = true;
            this.connectPickaxe();
          }
          const pose = this.swingOffset(t);
          // With the arm bound, the wrist carries the chop. The grip stays still in the palm.
          const toolScale = this.swingBones.rightUpperArm ? 0 : 1;
          offsetX = pose.x * toolScale;
          offsetZ = pose.z * toolScale;
        }
        this.heldPickaxe.rotation.x = this.pickaxeRestX + offsetX;
        this.heldPickaxe.rotation.z = this.pickaxeRestZ + offsetZ;
        this.heldPickaxe.visible = this.equippedPickaxe && !this.flying;
      }
      for (let i = this.shards.length - 1; i >= 0; i -= 1) {
        const shard = this.shards[i];
        shard.life -= dt;
        shard.velocity.y -= 12 * dt;
        shard.mesh.position.addScaledVector(shard.velocity, dt);
        shard.mesh.rotation.x += shard.spin.x * dt;
        shard.mesh.rotation.y += shard.spin.y * dt;
        if (shard.life > 0) continue;
        shard.mesh.parent?.remove(shard.mesh);
        this.shards.splice(i, 1);
      }
      for (let i = this.lootDrops.length - 1; i >= 0; i -= 1) {
        const drop = this.lootDrops[i];
        drop.ready -= dt;
        const ground = drop.mesh.userData.groundY as number;
        if (drop.mesh.position.y > ground) {
          drop.velocityY -= 14 * dt;
          drop.mesh.position.y += drop.velocityY * dt;
          if (drop.mesh.position.y <= ground) {
            drop.mesh.position.y = ground;
            drop.velocityY = 0;
          }
        }
        if (drop.kind === "diamonds") {
          drop.mesh.rotation.y += dt * 0.7;
        }
        if (drop.ready > 0) continue;
        // Diamant cible · ramassage au tap seulement.
        if (drop.kind === "diamonds" && drop.target) continue;
        if (this._player.position.distanceTo(drop.mesh.position) >= PICKUP_REACH) continue;
        drop.mesh.parent?.remove(drop.mesh);
        this.lootDrops.splice(i, 1);
        if (drop.kind === "drone") {
          this.collectDroneLoot();
        } else {
          this.collectDiamondPack(drop.diamonds);
          if (drop.target) this.openPodium();
        }
      }
      const bob = performance.now() / 1000;
      for (const item of this.pickups) {
        const base = item.userData.baseY as number;
        const lift = (item.userData.bob as number) || 0.08;
        item.position.y = base + Math.sin(bob * 3 + item.position.x) * lift;
      }
      if (this.powerLeft <= 0) {
        for (let i = this.pickups.length - 1; i >= 0; i -= 1) {
          const item = this.pickups[i];
          if (this._player.position.distanceTo(item.position) >= PICKUP_REACH) continue;
          // Sol · chaussures seulement (drone = butin coffre).
          if (item.userData.kind !== "sprint") continue;
          item.parent?.remove(item);
          this.pickups.splice(i, 1);
          this.grantPickup("sprint");
          break;
        }
      }
    }
    if (this.pickupMode) this.pollBasket(dt);
    this.postPosition(dt);
    if (this.drone && this._player) {
      const dir = Camera.current?.getWorldDirection(new Vector3());
      this.drone.update(dt, this._player.position, dir ? Math.atan2(dir.x, dir.z) : 0);
    }
    this.water?.update(dt);
  };

  onDispose = () => {
    console.log("[Game] Game disposed");
  };
}
