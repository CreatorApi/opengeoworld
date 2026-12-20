/**
 * Avatars distants (bots démo / co-joueurs) · mêmes VRM que le joueur,
 * look/couleur distincts · marche face avant (même convention que Mover).
 *
 * Orientation VRM : Mover utilise
 *   atan2(dx, dz) + Math.PI  (componentType !== "model")
 * Sans le +π, le clip "walk" avance pendant que le corps regarde l’arrière.
 */
import type { AvatarComponent, Space } from "@opengeoworld/engine";
import { CanvasTexture, Quaternion, Sprite, SpriteMaterial, Vector3 } from "three";

export type RemotePlayerPose = {
  username: string;
  displayName?: string;
  level?: number;
  x: number;
  z: number;
};

type RemoteEntry = {
  avatar: AvatarComponent;
  target: Vector3;
  anim: "idle" | "walk";
  /** Quaternion courant (slerp / rotateTowards). */
  quat: Quaternion;
  targetQuat: Quaternion;
  badge: Sprite;
  badgeKey: string;
};

export function playerBadgeKey(displayName: string, level: number): string {
  return `${displayName}|${level}`;
}

export function makePlayerBadge(displayName: string, level: number): Sprite | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 112;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "rgba(12, 16, 22, 0.84)";
  ctx.beginPath();
  ctx.roundRect(8, 8, 304, 96, 22);
  ctx.fill();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#F8FAFC";
  ctx.font = "700 26px sans-serif";
  ctx.fillText(displayName.slice(0, 18), 160, 38);
  ctx.fillStyle = "#FDE047";
  ctx.font = "700 22px sans-serif";
  ctx.fillText(`DropTrozor ${level}`, 160, 72);
  const texture = new CanvasTexture(canvas);
  const material = new SpriteMaterial({ map: texture, transparent: true, depthTest: false });
  const badge = new Sprite(material);
  badge.scale.set(1.35, 0.48, 1);
  badge.renderOrder = 20;
  return badge;
}

function cleanLevel(level: number | undefined): number {
  return Number.isFinite(level) ? Math.max(1, Math.min(50, Math.round(level as number))) : 1;
}

function cleanName(player: RemotePlayerPose): string {
  return (player.displayName || player.username).replace(/[<>&]/g, "").trim().slice(0, 40) || player.username;
}

/** Même chemins que utils PLAYER_LOOK_URLS · corps VRM joueur, couleurs distinctes. */
const REMOTE_LOOK_URLS = [
  "/engine-assets/vrms/homme-rouge.vrm",
  "/engine-assets/vrms/homme-jaune.vrm",
  "/engine-assets/vrms/homme-azur.vrm",
  "/engine-assets/vrms/homme-nuit.vrm",
  "/engine-assets/vrms/homme-blanc.vrm",
  "/engine-assets/vrms/femme-rouge.vrm",
  "/engine-assets/vrms/femme-jaune.vrm",
  "/engine-assets/vrms/femme-azur.vrm",
];

const DEFAULT_PLAYER_VRM = "/engine-assets/vrms/human.vrm";
/** Aligné game-script SPEED. */
const WALK_SPEED = 4;
const AVATAR_SCALE = 0.66;
/** Hystérésis anim · évite idle↔walk qui clignote. */
const WALK_START_DIST = 0.12;
const WALK_STOP_DIST = 0.05;
/** Décalage face VRM · identique Mover._applyRotation (avatar ≠ model). */
const VRM_FACING_OFFSET = Math.PI;

const UP = new Vector3(0, 1, 0);

function hashIndex(username: string, modulo: number): number {
  let hash = 0;
  for (let i = 0; i < username.length; i += 1) {
    hash = (hash * 33 + username.charCodeAt(i)) >>> 0;
  }
  return modulo > 0 ? hash % modulo : 0;
}

function lookUrlFor(username: string, playerVrmUrl: string): string {
  const pool = REMOTE_LOOK_URLS.filter((url) => url !== playerVrmUrl);
  const list = pool.length > 0 ? pool : REMOTE_LOOK_URLS;
  return list[hashIndex(username, list.length)] ?? DEFAULT_PLAYER_VRM;
}

function safeComponentId(username: string): string {
  return `remote-${username.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)}`;
}

/** Yaw monde pour un VRM qui avance dans la direction (dx, dz). */
function facingYaw(dx: number, dz: number): number {
  return Math.atan2(dx, dz) + VRM_FACING_OFFSET;
}

export class RemoteAvatarLayer {
  private space: Space | null = null;
  private groundY = 0;
  private scale = AVATAR_SCALE;
  private playerVrmUrl = DEFAULT_PLAYER_VRM;
  private entries = new Map<string, RemoteEntry>();
  private spawning = new Set<string>();
  private scratchPos = new Vector3();

  attach(opts: {
    space: Space;
    groundY?: number;
    scale?: number;
    playerVrmUrl?: string | null;
  }) {
    this.space = opts.space;
    this.groundY = opts.groundY ?? 0;
    this.scale =
      Number.isFinite(opts.scale) && (opts.scale as number) > 0
        ? (opts.scale as number)
        : AVATAR_SCALE;
    const url = (opts.playerVrmUrl ?? "").trim();
    this.playerVrmUrl = url || DEFAULT_PLAYER_VRM;
  }

  setGroundY(y: number) {
    this.groundY = y;
  }

  /** Remplace / met à jour la liste live (coords locales X est / −Z nord). */
  sync(players: RemotePlayerPose[]) {
    if (!this.space) return;
    const seen = new Set<string>();

    for (const player of players) {
      if (!player?.username || !Number.isFinite(player.x) || !Number.isFinite(player.z)) {
        continue;
      }
      seen.add(player.username);
      const entry = this.entries.get(player.username);
      if (entry) {
        entry.target.set(player.x, this.groundY, player.z);
        const name = cleanName(player);
        const level = cleanLevel(player.level);
        const key = playerBadgeKey(name, level);
        if (key !== entry.badgeKey) {
          const next = makePlayerBadge(name, level);
          if (next && this.space) {
            entry.badge.parent?.remove(entry.badge);
            this.space.add(next);
            entry.badge = next;
            entry.badgeKey = key;
          }
        }
        continue;
      }
      if (!this.spawning.has(player.username)) {
        void this.spawn(player);
      }
    }

    for (const [username, entry] of this.entries) {
      if (seen.has(username)) continue;
      this.destroyEntry(username, entry);
    }
  }

  private async spawn(player: RemotePlayerPose) {
    const space = this.space;
    if (!space) return;
    if (this.entries.has(player.username) || this.spawning.has(player.username)) return;
    this.spawning.add(player.username);

    const scale = this.scale;
    const url = lookUrlFor(player.username, this.playerVrmUrl);
    try {
      const avatar = (await space.components.create(
        {
          type: "avatar",
          id: safeComponentId(player.username),
          name: player.username,
          url,
          position: { x: player.x, y: this.groundY, z: player.z },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: scale, y: scale, z: scale },
          useCpuAnimation: true,
          animation: "idle",
          opacity: 1,
          text: "",
          ignoreLOD: true,
        } as any,
        { transient: true },
      )) as AvatarComponent;

      try {
        (avatar as any).collider?.setEnabled?.(false);
        avatar.rigidBody?.colliders?.forEach((c: { setEnabled?: (v: boolean) => void }) => {
          c.setEnabled?.(false);
        });
      } catch {
        /* moteur sans API collider */
      }

      avatar.play("idle", { fadeIn: 0.2, loop: "repeat", persist: true });

      const name = cleanName(player);
      const level = cleanLevel(player.level);
      const badge = makePlayerBadge(name, level);
      if (!badge) return;
      space.add(badge);

      const quat = new Quaternion().copy(avatar.quaternion);
      this.entries.set(player.username, {
        avatar,
        target: new Vector3(player.x, this.groundY, player.z),
        anim: "idle",
        quat,
        targetQuat: quat.clone(),
        badge,
        badgeKey: playerBadgeKey(name, level),
      });
      badge.position.set(player.x, this.groundY + 2.15, player.z);
    } catch (error) {
      console.warn("[remote-avatars] spawn failed", player.username, error);
    } finally {
      this.spawning.delete(player.username);
    }
  }

  private setAnim(entry: RemoteEntry, next: "idle" | "walk", speed = 1) {
    if (entry.anim === next) {
      // Ajuste le timeScale sans rejouer le clip (évite reset / moonwalk).
      try {
        (entry.avatar as any)._avatar?.vrm?.setAnimationSpeed?.(speed);
      } catch {
        /* ignore */
      }
      return;
    }
    entry.anim = next;
    entry.avatar.play(next, {
      fadeIn: 0.22,
      loop: "repeat",
      persist: true,
      stopAll: true,
      speed,
    });
  }

  private commitPose(entry: RemoteEntry, x: number, y: number, z: number) {
    const { avatar, quat } = entry;
    this.scratchPos.set(x, y, z);
    avatar.position.copy(this.scratchPos);
    avatar.quaternion.copy(quat);
    try {
      avatar.rigidBody?.teleport(this.scratchPos, quat);
    } catch {
      /* pas de rigidbody */
    }
  }

  /** Déplacement à vitesse marche · face = direction du pas (+π VRM). */
  update(dt: number) {
    const stepDt = Math.max(0, Math.min(0.05, dt));

    for (const entry of this.entries.values()) {
      const { avatar, target } = entry;
      target.y = this.groundY;
      const dx = target.x - avatar.position.x;
      const dz = target.z - avatar.position.z;
      const dist = Math.hypot(dx, dz);

      const shouldWalk =
        entry.anim === "walk" ? dist > WALK_STOP_DIST : dist > WALK_START_DIST;

      if (shouldWalk && dist > 1e-6) {
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const step = Math.min(dist, WALK_SPEED * stepDt);
        const nx = avatar.position.x + dirX * step;
        const nz = avatar.position.z + dirZ * step;

        // Face dans le sens du déplacement réel (pas l’inverse).
        entry.targetQuat.setFromAxisAngle(UP, facingYaw(dirX, dirZ));
        const angle = entry.quat.angleTo(entry.targetQuat);
        if (angle > 1e-4) {
          // Même courbe que Mover · tourne vite si grand écart.
          const force = 10 + 10 * Math.min(1, angle / Math.PI);
          entry.quat.rotateTowards(entry.targetQuat, Math.min(stepDt * force, 1));
        } else {
          entry.quat.copy(entry.targetQuat);
        }

        this.commitPose(entry, nx, this.groundY, nz);
        entry.badge.position.set(nx, this.groundY + 2.15, nz);
        // Vitesse anim ~ vitesse réelle (ralentit près de la cible).
        const speedFactor = Math.max(0.75, Math.min(1.15, step / (WALK_SPEED * stepDt || 1)));
        this.setAnim(entry, "walk", speedFactor);
      } else {
        this.commitPose(entry, target.x, this.groundY, target.z);
        entry.badge.position.set(target.x, this.groundY + 2.15, target.z);
        this.setAnim(entry, "idle", 1);
      }
    }
  }

  private destroyEntry(username: string, entry: RemoteEntry) {
    try {
      entry.avatar.destroy();
    } catch {
      /* déjà disposé */
    }
    entry.badge.parent?.remove(entry.badge);
    this.entries.delete(username);
  }

  dispose() {
    for (const [username, entry] of this.entries) {
      this.destroyEntry(username, entry);
    }
    this.entries.clear();
    this.spawning.clear();
    this.space = null;
  }
}
