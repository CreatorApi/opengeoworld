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
import { BoxGeometry, ConeGeometry, CylinderGeometry, Euler, Group, Mesh, MeshStandardMaterial, Object3D, OctahedronGeometry, Quaternion, SphereGeometry, Vector3 } from "three";
import { createDrone, type Drone } from "@/lib/drone";
import { DRONE_LOOT_USE_SECONDS, rollDroneLoot } from "@/lib/droneLoot";
import { createWater, type Water } from "@/lib/water";
import { createGame, BASE_PATH } from "@/lib/utils";
import { DRONE_START_HEIGHT, loadCurrentPlace } from "@/lib/place";
import { playChestHit } from "@/lib/chest-hit-sound";
import { playPickaxeSwing, updateFootsteps } from "@/lib/field-sounds";
import { selectLobbyTheme } from "@/lib/lobby-themes";
import { RemoteAvatarLayer, type RemotePlayerPose } from "@/lib/remote-avatars";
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
  private chests: { mesh: Object3D; target: boolean; blows: number; shake: number }[] = [];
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
  private pickaxePower = 1;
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
      this.pickaxePower = Number.isFinite(power) && power >= 1 ? Math.round(power) : 1;
      setPickaxe({
        pickaxe: true,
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
      players?: RemotePlayerPose[];
      x?: number;
      y?: number;
    };

    // Inventaire RN → visuel in-game (pioche / casque / plastron / bottes / gants).
    if (msg.type === "world:equipment") {
      console.info("[Game] world:equipment reçu", {
        hands: msg.hands ?? null,
        head: msg.head ?? null,
        torso: msg.torso ?? null,
        feet: msg.feet ?? null,
        legs: msg.legs ?? null,
      });
      this.applyEquipmentVisual(msg);
      return;
    }

    // Co-joueurs 2D (API drop-players) → avatars 3D.
    if (msg.type === "world:players") {
      this.ensureRemoteAvatarsAttached();
      this.remoteAvatars.sync(Array.isArray(msg.players) ? msg.players : []);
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
   * Limite : overlays primitives (pas de skinning cloth) · approximatif mais animé.
   */
  private syncGearToBones(loadout: {
    hands?: string | null;
    head?: string | null;
    torso?: string | null;
    feet?: string | null;
    legs?: string | null;
  }) {
    this.clearGearBonePieces();
    if (!this._player) return;

    // 1) Casque · calotte ouverte · visage / yeux libres.
    if (loadout.head === "helmet") {
      this.attachGearPiece("helmet", "head", this.makeHelmetMesh(), {
        x: 0,
        y: 0.06,
        z: 0,
      });
    }

    // 2) T-shirt / manteau · chest (épaules→taille) + manches sur les bras.
    // Proportions calées sur VRM human ~échelle 0.66 · tubes un peu plus larges que le mesh.
    if (loadout.torso === "armor") {
      const coatMat = new MeshStandardMaterial({
        color: 0x34d399,
        emissive: 0x065f46,
        emissiveIntensity: 0.28,
        roughness: 0.5,
      });
      // chest = centre du buste · descendre le volume pour couvrir jusqu’à la taille.
      this.attachGearPiece("coatBody", "chest", this.makeCoatBody(coatMat), {
        x: 0,
        y: -0.12,
        z: 0.02,
      });
      // Manches : centrées sur le segment d’os (Y négatif VRM).
      this.attachGearPiece("coatLSleeve", "leftUpperArm", this.makeSleeve(coatMat, 0.28), {
        x: 0,
        y: -0.14,
        z: 0,
      });
      this.attachGearPiece("coatRSleeve", "rightUpperArm", this.makeSleeve(coatMat, 0.28), {
        x: 0,
        y: -0.14,
        z: 0,
      });
      this.attachGearPiece("coatLFore", "leftLowerArm", this.makeSleeve(coatMat, 0.22), {
        x: 0,
        y: -0.1,
        z: 0,
      });
      this.attachGearPiece("coatRFore", "rightLowerArm", this.makeSleeve(coatMat, 0.22), {
        x: 0,
        y: -0.1,
        z: 0,
      });
    }

    // 3) Pantalon · ceinture bassin + cuisses + mollets (bassin→chevilles).
    if (loadout.legs === "pants") {
      const pantsMat = new MeshStandardMaterial({
        color: 0xa78bfa,
        emissive: 0x4c1d95,
        emissiveIntensity: 0.2,
        roughness: 0.58,
      });
      this.attachGearPiece("pantsWaist", "hips", this.makePantsWaist(pantsMat), {
        x: 0,
        y: -0.02,
        z: 0,
      });
      // Cuisses · rayon large pour envelopper le mesh jambe.
      this.attachGearPiece("pantsL", "leftUpperLeg", this.makeLimbTube(pantsMat, 0.078, 0.4), {
        x: 0,
        y: -0.2,
        z: 0,
      });
      this.attachGearPiece("pantsR", "rightUpperLeg", this.makeLimbTube(pantsMat, 0.078, 0.4), {
        x: 0,
        y: -0.2,
        z: 0,
      });
      this.attachGearPiece("pantsLLow", "leftLowerLeg", this.makeLimbTube(pantsMat, 0.062, 0.36), {
        x: 0,
        y: -0.18,
        z: 0,
      });
      this.attachGearPiece("pantsRLow", "rightLowerLeg", this.makeLimbTube(pantsMat, 0.062, 0.36), {
        x: 0,
        y: -0.18,
        z: 0,
      });
    }

    // 4) Bottes · un pied = un bone.
    if (loadout.feet === "boots") {
      const bootMat = new MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x075985,
        emissiveIntensity: 0.28,
        roughness: 0.5,
      });
      this.attachGearPiece("bootL", "leftFoot", this.makeBoot(bootMat), {
        x: 0,
        y: -0.01,
        z: 0.05,
      });
      this.attachGearPiece("bootR", "rightFoot", this.makeBoot(bootMat), {
        x: 0,
        y: -0.01,
        z: 0.05,
      });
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

  private attachGearPiece(
    id: string,
    boneName: string,
    mesh: Group,
    local: { x: number; y: number; z: number },
  ) {
    const bone = this.resolveBone(boneName);
    mesh.position.set(local.x, local.y, local.z);
    mesh.name = `gear_${id}`;
    if (bone) {
      bone.add(mesh);
    } else {
      console.warn("[Game] bone manquant · skip pièce", boneName, id);
      return;
    }
    this.gearBonePieces.set(id, mesh);
  }

  /**
   * Casque mineur ouvert : calotte (hémisphère haut) + bord avant.
   * Le bas du visage / yeux restent libres (phi limité · pas de sphère pleine).
   */
  private makeHelmetMesh(): Group {
    const group = new Group();
    const mat = new MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xb45309,
      emissiveIntensity: 0.4,
      roughness: 0.42,
      metalness: 0.22,
    });
    // phiLength ≈ 0.48π → uniquement le dessus du crâne.
    const dome = new Mesh(
      new SphereGeometry(0.125, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.48),
      mat,
    );
    dome.position.y = 0.04;
    dome.renderOrder = 2;
    // Visière / bord · au-dessus du front, pas devant les yeux.
    const brim = new Mesh(
      new BoxGeometry(0.2, 0.02, 0.08),
      new MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xb45309,
        emissiveIntensity: 0.28,
        roughness: 0.5,
      }),
    );
    brim.position.set(0, 0.01, 0.09);
    // Protège-oreilles fins (côtés) · n’occultent pas le visage.
    const earMat = mat;
    const leftEar = new Mesh(new BoxGeometry(0.02, 0.06, 0.06), earMat);
    leftEar.position.set(-0.11, -0.01, 0);
    const rightEar = new Mesh(new BoxGeometry(0.02, 0.06, 0.06), earMat);
    rightEar.position.set(0.11, -0.01, 0);
    group.add(dome, brim, leftEar, rightEar);
    return group;
  }

  /**
   * T-shirt / manteau collé au buste VRM.
   * Épaules plus larges, taille plus étroite, longueur jusqu’aux hanches.
   * scale Z réduit pour coller au thorax (pas un tonneau).
   */
  private makeCoatBody(mat: MeshStandardMaterial): Group {
    const group = new Group();
    // Haut (épaules / poitrine)
    const chest = new Mesh(new CylinderGeometry(0.13, 0.11, 0.22, 14), mat);
    chest.scale.set(1.35, 1, 0.72);
    chest.position.y = 0.1;
    // Bas (ventre → taille)
    const belly = new Mesh(new CylinderGeometry(0.11, 0.125, 0.2, 14), mat);
    belly.scale.set(1.25, 1, 0.7);
    belly.position.y = -0.1;
    // Ourlet léger sur les hanches
    const hem = new Mesh(new CylinderGeometry(0.13, 0.135, 0.06, 14), mat);
    hem.scale.set(1.3, 1, 0.75);
    hem.position.y = -0.22;
    // Col ras-du-cou
    const collar = new Mesh(new CylinderGeometry(0.07, 0.08, 0.04, 12), mat);
    collar.scale.set(1.2, 1, 0.85);
    collar.position.set(0, 0.22, 0.01);
    group.add(chest, belly, hem, collar);
    return group;
  }

  /** Manche cylindrique le long de l’os du bras (axe Y local VRM). */
  private makeSleeve(mat: MeshStandardMaterial, length: number): Group {
    const group = new Group();
    const sleeve = new Mesh(
      new CylinderGeometry(0.052, 0.048, length, 12),
      mat,
    );
    group.add(sleeve);
    return group;
  }

  /** Ceinture / bassin · relie les deux jambes du pantalon. */
  private makePantsWaist(mat: MeshStandardMaterial): Group {
    const group = new Group();
    const waist = new Mesh(new CylinderGeometry(0.14, 0.15, 0.1, 14), mat);
    waist.scale.set(1.15, 1, 0.78);
    group.add(waist);
    return group;
  }

  private makeLimbTube(mat: MeshStandardMaterial, radius: number, length: number): Group {
    const group = new Group();
    // Légère conicité · plus large en haut (cuisse / mollet).
    group.add(
      new Mesh(new CylinderGeometry(radius * 0.92, radius, length, 12), mat),
    );
    return group;
  }

  private makeBoot(mat: MeshStandardMaterial): Group {
    const group = new Group();
    const ankle = new Mesh(new CylinderGeometry(0.045, 0.05, 0.08, 10), mat);
    ankle.position.y = 0.03;
    const sole = new Mesh(new BoxGeometry(0.095, 0.032, 0.17), mat);
    sole.position.set(0, -0.015, 0.035);
    const toe = new Mesh(new BoxGeometry(0.085, 0.038, 0.07), mat);
    toe.position.set(0, -0.005, 0.1);
    group.add(ankle, sole, toe);
    return group;
  }

  dispose() {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.onParentMessage);
      document.removeEventListener("message", this.onParentMessage as EventListener);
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
    if (this.powerLeft > 0) return;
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
  private blowsNeeded() {
    return Math.ceil(this.chestHits / this.pickaxePower);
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
    chest.shake = 0.16;
    const needed = this.blowsNeeded();
    const left = Math.max(0, needed - chest.blows);
    playChestHit(chest.blows, needed);
    setPickaxe({ pickaxe: true, pickaxeBlowsLeft: left, pickaxeNear: true });
    if (left > 0) return;
    this.smashChest(chest);
  }

  /** Last blow: shards + loot packs (diamants · éventuellement drone rare). */
  private smashChest(chest: (typeof this.chests)[number]) {
    const parent = chest.mesh.parent;
    const origin = chest.mesh.position.clone();
    parent?.remove(chest.mesh);
    const chestsBeforeSmash = this.chests.length;
    this.chests = this.chests.filter((entry) => entry !== chest);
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

    // Pack diamants (toujours).
    this.spawnLootDrop(parent, origin, {
      kind: "diamonds",
      target: chest.target,
      diamonds: this.packDiamonds,
      offsetX: 0,
      offsetZ: 0,
    });

    // Drone butin · rareté = f(nombre de coffres sur la map au moment de la casse).
    if (rollDroneLoot(chestsBeforeSmash)) {
      this.spawnLootDrop(parent, origin, {
        kind: "drone",
        target: false,
        diamonds: 0,
        offsetX: 0.55,
        offsetZ: -0.35,
      });
    }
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
    setFoundBanner(`Drone trouvé · ${this.droneCharges} charge(s) · clic pour voler`);
    this.postBasketEntry(entry);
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

  /** Three identical chests. One is the creator lot. The choice is not shown. */
  private placeDropChests() {
    if (!this._player?.parent || this.chests.length > 0) return;
    const origin = this._player.position;
    const spots = this.chestRoofs
      ? this.pickRoofSpots(this.chestRoofs, origin)
      : [
          { x: origin.x + 26, y: origin.y + 0.35, z: origin.z + 22 },
          { x: origin.x - 32, y: origin.y + 0.35, z: origin.z + 20 },
          { x: origin.x + 18, y: origin.y + 0.35, z: origin.z - 36 },
        ];
    if (spots.length === 0) return;
    const seed = typeof window === "undefined"
      ? "montmartre"
      : new URLSearchParams(window.location.search).get("drop") || "montmartre";
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) hash = (hash * 33 + seed.charCodeAt(i)) >>> 0;
    const target = hash % spots.length;
    spots.forEach((spot, index) => {
      const mesh = this.chestMesh();
      mesh.position.set(spot.x, spot.y, spot.z);
      this._player?.parent?.add(mesh);
      this.chests.push({ mesh, target: index === target, blows: 0, shake: 0 });
    });
  }

  /** Up to three roofs, spread apart, already filtered to a single jump from a ledge. */
  private pickRoofSpots(
    roofs: { x: number; y: number; z: number }[],
    origin: { x: number; z: number },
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
      if (chosen.length === 3) break;
    }
    return chosen;
  }

  /** Wood body, domed lid, two iron bands and a lock. Same size as the old gold box. */
  private chestMesh() {
    const group = new Group();
    const wood = new MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.78 });
    const lidWood = new MeshStandardMaterial({ color: 0x6e431f, roughness: 0.8 });
    const iron = new MeshStandardMaterial({ color: 0xb7bdc6, metalness: 0.72, roughness: 0.32 });
    const hole = new MeshStandardMaterial({ color: 0x1c2024, metalness: 0.4, roughness: 0.5 });

    const body = new Mesh(new BoxGeometry(0.9, 0.34, 0.55), wood);
    body.position.y = -0.105;
    const lid = new Mesh(new SphereGeometry(0.27, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), lidWood);
    lid.scale.set(1.62, 0.78, 0.98);
    lid.position.y = 0.065;
    group.add(body, lid);

    for (const x of [-0.22, 0.22]) {
      const band = new Mesh(new BoxGeometry(0.055, 0.36, 0.58), iron);
      band.position.set(x, -0.1, 0);
      const lidBand = new Mesh(new BoxGeometry(0.05, 0.14, 0.46), iron);
      lidBand.position.set(x, 0.15, 0);
      group.add(band, lidBand);
    }

    const plate = new Mesh(new BoxGeometry(0.14, 0.16, 0.04), iron);
    plate.position.set(0, -0.06, 0.29);
    const keyhole = new Mesh(new CylinderGeometry(0.018, 0.018, 0.05, 8), hole);
    keyhole.rotation.x = Math.PI / 2;
    keyhole.position.set(0, -0.05, 0.31);
    group.add(plate, keyhole);
    return group;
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
    this.powerKind = kind;
    // Drone butin · `DRONE_LOOT_USE_SECONDS` (calibrable · ne pas changer sans validation).
    const seconds = kind === "fly" ? DRONE_LOOT_USE_SECONDS : SPRINT_PICKUP_SECONDS;
    this.powerLeft = seconds;
    setGroundPower(seconds, kind);
    if (kind === "fly") this.setFlyingState(true);
  }

  private ensureRemoteAvatarsAttached() {
    if (this.remoteAvatarsAttached) return;
    if (!this.space || !this._player) return;
    const groundY = this._player.position.y ?? 0;
    const scale = this._player.scale?.x ?? 0.66;
    this.remoteAvatars.attach({
      space: this.space,
      groundY,
      scale: Number.isFinite(scale) && scale > 0 ? scale : 0.66,
      playerVrmUrl: this._player.vrmUrl ?? null,
    });
    this.remoteAvatarsAttached = true;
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
      const nearChest = this.nearestChest();
      const near = nearChest !== null;
      if (near !== this.pickaxeNear) {
        this.pickaxeNear = near;
        setPickaxe({
          pickaxe: true,
          pickaxeNear: near,
          pickaxeBlowsLeft: nearChest ? Math.max(0, this.blowsNeeded() - nearChest.blows) : this.blowsNeeded(),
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
        if (drop.ready > 0) continue;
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
