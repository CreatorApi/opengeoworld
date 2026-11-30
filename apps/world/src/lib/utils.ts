import { Engine, EnterSpaceOpts, CreateSpaceResult } from "@opengeoworld/engine";
import { applyPlace, type LoadedPlace } from "@/lib/place";
import { lobbyModelComponents, type LobbyTheme } from "@/lib/lobby-themes";

/** Where the world is served from (e.g. "/world" or "/opengeoworld/world"), set at build time. */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export interface LoadGameOpts {
  /**
   * Base URL for the base scene and asset paths: the scene is fetched from
   * `{baseUrl}/data/scene.base.json` and "/assets/..." URLs in it are prefixed with it.
   */
  baseUrl: string;
  /** The place built by the web app, added to the base scene. */
  place?: LoadedPlace | null;
  /** Waiting room decoration. Used instead of a city place. */
  lobby?: LobbyTheme | null;
  /** One of the six look ids. Unknown values keep the default body. */
  avatar?: string | null;
}

/**
 * Create the game space: base scene + the visitor's place.
 * Returns the Space and a reveal function for controlling intro fade timing.
 */
/** Same bones, two bodies, six shirts. Anything else stays on the default file. `bleu` is the man in blue. */
const PLAYER_LOOK_URLS: Record<string, string> = {
  bleu: "/engine-assets/vrms/human.vrm",
  "homme-bleu": "/engine-assets/vrms/human.vrm",
  "homme-nuit": "/engine-assets/vrms/homme-nuit.vrm",
  "homme-blanc": "/engine-assets/vrms/homme-blanc.vrm",
  "homme-jaune": "/engine-assets/vrms/homme-jaune.vrm",
  "homme-azur": "/engine-assets/vrms/homme-azur.vrm",
  "homme-rouge": "/engine-assets/vrms/homme-rouge.vrm",
  "femme-bleu": "/engine-assets/vrms/femme-bleu.vrm",
  "femme-nuit": "/engine-assets/vrms/femme-nuit.vrm",
  "femme-blanc": "/engine-assets/vrms/femme-blanc.vrm",
  "femme-jaune": "/engine-assets/vrms/femme-jaune.vrm",
  "femme-azur": "/engine-assets/vrms/femme-azur.vrm",
  "femme-rouge": "/engine-assets/vrms/femme-rouge.vrm",
};

export async function createGame(opts: LoadGameOpts): Promise<CreateSpaceResult> {
  const { baseUrl, place, lobby, avatar } = opts;

  const res = await fetch(`${baseUrl}/data/scene.base.json`);
  let game = (await res.json()) as EnterSpaceOpts["game"];
  if (place) game = applyPlace(game as any, place) as typeof game;
  const lookUrl = avatar ? PLAYER_LOOK_URLS[avatar] : undefined;
  if (lookUrl) {
    const comps = (game as { components: Record<string, { type?: string; url?: string }> }).components;
    const player = Object.values(comps).find((component) => component.type === "avatar");
    if (player) player.url = lookUrl;
  }
  if (lobby) {
    const comps = (game as { components: Record<string, unknown> }).components;
    Object.assign(comps, lobbyModelComponents(lobby, baseUrl));
    const avatar = Object.values(comps).find((component) => (component as { type?: string }).type === "avatar") as
      | { scale?: { x: number; y: number; z: number }; position?: { x: number; y: number; z: number } }
      | undefined;
    if (avatar) {
      avatar.scale = { x: 0.66, y: 0.66, z: 0.66 };
      avatar.position = { x: 0, y: 1, z: 8 };
    }
  }

  const engine = Engine.getInstance();

  return engine.createSpace({
    mode: "game",
    game,
    assets: { baseUrl, engineAssetsBase: `${baseUrl}/engine-assets` },
    userReady: Promise.resolve({ id: "visitor", name: "Visitor" }),
  });
}
