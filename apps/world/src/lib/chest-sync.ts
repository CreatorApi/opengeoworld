/**
 * Sync coffres · REST anti-triche + WebSocket snapshot.
 */

export type ChestSnap = {
  id: string;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  wanted: boolean;
  brokenBy: string | null;
};

type HitBody = {
  ok?: boolean;
  broken?: boolean;
  brokenBy?: string | null;
  snapshot?: { seq: number; chests: ChestSnap[] };
  error?: string;
};

function apiBase(): string {
  if (typeof window === "undefined") return "http://127.0.0.1:3010";
  const q = new URLSearchParams(window.location.search).get("api");
  if (q) return q.replace(/\/$/, "");
  const host = window.location.hostname;
  return `http://${host}:3010`;
}

export async function seedChestsOnServer(
  dropId: string,
  chests: { id: string; x: number; y: number; z: number; hp: number }[],
): Promise<ChestSnap[] | null> {
  try {
    const res = await fetch(`${apiBase()}/drop/${encodeURIComponent(dropId)}/chests/seed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chests }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { chests?: ChestSnap[] };
    return body.chests ?? null;
  } catch {
    return null;
  }
}

export async function postChestHit(input: {
  dropId: string;
  chestId: string;
  userId: string;
  x: number;
  y: number;
  z: number;
}): Promise<HitBody | null> {
  try {
    const res = await fetch(
      `${apiBase()}/drop/${encodeURIComponent(input.dropId)}/chests/hit`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chestId: input.chestId,
          userId: input.userId,
          x: input.x,
          y: input.y,
          z: input.z,
        }),
      },
    );
    return (await res.json()) as HitBody;
  } catch {
    return null;
  }
}

export async function resumeChests(dropId: string): Promise<ChestSnap[] | null> {
  try {
    const res = await fetch(`${apiBase()}/drop/${encodeURIComponent(dropId)}/chests`);
    if (!res.ok) return null;
    const body = (await res.json()) as { chests?: ChestSnap[] };
    return body.chests ?? null;
  } catch {
    return null;
  }
}

export function openChestSocket(
  dropId: string,
  onSnapshot: (chests: ChestSnap[]) => void,
): WebSocket | null {
  if (typeof window === "undefined") return null;
  const http = apiBase();
  const wsUrl = http.replace(/^http/, "ws") + `/drop-ws?drop=${encodeURIComponent(dropId)}`;
  try {
    const socket = new WebSocket(wsUrl);
    socket.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; chests?: ChestSnap[] };
        if (msg.chests) onSnapshot(msg.chests);
      } catch {
        /* ignore */
      }
    };
    return socket;
  } catch {
    return null;
  }
}
