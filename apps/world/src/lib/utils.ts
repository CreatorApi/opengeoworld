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
}

/**
 * Create the game space: base scene + the visitor's place.
 * Returns the Space and a reveal function for controlling intro fade timing.
 */
export async function createGame(opts: LoadGameOpts): Promise<CreateSpaceResult> {
  const { baseUrl, place, lobby } = opts;

  const res = await fetch(`${baseUrl}/data/scene.base.json`);
  let game = (await res.json()) as EnterSpaceOpts["game"];
  if (place) game = applyPlace(game as any, place) as typeof game;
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
