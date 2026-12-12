/**
 * Avatars distants (bots démo / co-joueurs) · mêmes VRM que le joueur,
 * look/couleur distincts · marche idle/walk fluide (world:players).
 */
import type { AvatarComponent, Space } from "@opengeoworld/engine";
import { Vector3 } from "three";

export type RemotePlayerPose = {
  username: string;
  x: number;
  z: number;
};

type RemoteEntry = {
  avatar: AvatarComponent;
  target: Vector3;
  anim: "idle" | "walk";
  yaw: number;
};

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
const MOVE_EPS = 0.04;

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

function lerpAngle(from: number, to: number, t: number): number {
  let delta = to - from;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return from + delta * t;
}

export class RemoteAvatarLayer {
  private space: Space | null = null;
  private groundY = 0;
  private scale = AVATAR_SCALE;
  private playerVrmUrl = DEFAULT_PLAYER_VRM;
  private entries = new Map<string, RemoteEntry>();
  private spawning = new Set<string>();
  private scratch = new Vector3();

  attach(opts: {
    space: Space;
    groundY?: number;
    scale?: number;
    playerVrmUrl?: string | null;
  }) {
    this.space = opts.space;
    this.groundY = opts.groundY ?? 0;
    this.scale = Number.isFinite(opts.scale) && (opts.scale as number) > 0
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

      // Pas de collision joueur · proxy cinématique.
      try {
        (avatar as any).collider?.setEnabled?.(false);
        avatar.rigidBody?.colliders?.forEach((c: { setEnabled?: (v: boolean) => void }) => {
          c.setEnabled?.(false);
        });
      } catch {
        /* moteur sans API collider */
      }

      avatar.play("idle", { fadeIn: 0.15, loop: "repeat", persist: true });

      this.entries.set(player.username, {
        avatar,
        target: new Vector3(player.x, this.groundY, player.z),
        anim: "idle",
        yaw: avatar.rotation.y,
      });
    } catch (error) {
      console.warn("[remote-avatars] spawn failed", player.username, error);
    } finally {
      this.spawning.delete(player.username);
    }
  }

  private setAnim(entry: RemoteEntry, next: "idle" | "walk") {
    if (entry.anim === next) return;
    entry.anim = next;
    entry.avatar.play(next, {
      fadeIn: 0.18,
      loop: "repeat",
      persist: true,
      stopAll: true,
    });
  }

  private placeAvatar(entry: RemoteEntry, x: number, y: number, z: number, yaw: number) {
    const { avatar } = entry;
    this.scratch.set(x, y, z);
    avatar.position.copy(this.scratch);
    avatar.rotation.y = yaw;
    entry.yaw = yaw;
    try {
      avatar.rigidBody?.teleport(this.scratch, avatar.quaternion);
    } catch {
      /* pas de rigidbody */
    }
  }

  /** Déplacement à vitesse marche + anim idle/walk. */
  update(dt: number) {
    const stepDt = Math.max(0, Math.min(0.05, dt));
    const turn = 1 - Math.exp(-10 * stepDt);

    for (const entry of this.entries.values()) {
      const { avatar, target } = entry;
      target.y = this.groundY;
      const dx = target.x - avatar.position.x;
      const dz = target.z - avatar.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > MOVE_EPS) {
        const step = Math.min(dist, WALK_SPEED * stepDt);
        const nx = avatar.position.x + (dx / dist) * step;
        const nz = avatar.position.z + (dz / dist) * step;
        const facing = Math.atan2(dx, dz);
        const yaw = lerpAngle(entry.yaw, facing, turn);
        this.placeAvatar(entry, nx, this.groundY, nz, yaw);
        this.setAnim(entry, "walk");
      } else {
        this.placeAvatar(entry, target.x, this.groundY, target.z, entry.yaw);
        this.setAnim(entry, "idle");
      }
    }
  }

  private destroyEntry(username: string, entry: RemoteEntry) {
    try {
      entry.avatar.destroy();
    } catch {
      /* déjà disposé */
    }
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
