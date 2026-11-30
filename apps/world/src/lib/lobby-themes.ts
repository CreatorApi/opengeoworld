/**
 * Waiting-lobby decorations. Add a theme to this list to make it available.
 * The walk through the real city does not use this list.
 */

export type LobbyPiece = {
  file: string;
  position: [number, number, number];
  rotationY?: number;
  scale?: number;
};

export type LobbyTheme = {
  id: string;
  label: string;
  /** Folder under /lobby/themes/, served with the world base path. */
  folder: string;
  pieces: LobbyPiece[];
};

const quaterniusPlatformer: LobbyTheme = {
  id: "quaternius-platformer",
  label: "Plateforme colorée",
  folder: "quaternius-platformer",
  pieces: [
    { file: "RockPlatforms_Large.gltf", position: [0, 0, 0] },
    { file: "Goal_Flag.gltf", position: [0, 1.6, 0], scale: 0.7 },
    { file: "Tree.gltf", position: [-3.2, 0, 1.4], rotationY: 0.4 },
    { file: "Tree_Fruit.gltf", position: [3.1, 0, -1.2], rotationY: 1.2 },
    { file: "Bush.gltf", position: [-1.6, 0, 2.2] },
    { file: "Bush_Fruit.gltf", position: [1.8, 0, 2.4], rotationY: 0.8 },
    { file: "Plant_Large.gltf", position: [2.4, 0, 1.5] },
    { file: "Plant_Small.gltf", position: [-2.2, 0, -1.6] },
    { file: "Grass_1.gltf", position: [-0.8, 0, 1.5] },
    { file: "Grass_2.gltf", position: [0.9, 0, -1.4] },
    { file: "Rock_1.gltf", position: [-2.6, 0, -0.4] },
    { file: "Rock_2.gltf", position: [2.2, 0, 0.6], rotationY: 0.6 },
    { file: "Cloud_1.gltf", position: [-3.2, 6.2, -1.2] },
    { file: "Cloud_2.gltf", position: [3.4, 6.6, 1.6] },
    { file: "Cloud_3.gltf", position: [0.4, 7.2, -2.6] },
  ],
};

export const LOBBY_THEMES: LobbyTheme[] = [quaterniusPlatformer];

/** One engine model per piece, with a fixed mesh collider so the avatar can walk on it. */
export function lobbyModelComponents(theme: LobbyTheme, baseUrl: string): Record<string, unknown> {
  const root = baseUrl.replace(/\/?$/, "");
  const components: Record<string, unknown> = {};
  theme.pieces.forEach((piece, index) => {
    const scale = piece.scale ?? 1;
    components[`lobby-${index}`] = {
      type: "model",
      kit: "cyber",
      id: `lobby-${index}`,
      name: piece.file,
      mime_type: "model/gltf+json",
      url: `${root}/lobby/themes/${theme.folder}/${piece.file}`,
      optimized: { high: "", low: "", low_compressed: "" },
      meta: { addedBy: "trosor-lobby", placeholder: "" },
      position: { x: piece.position[0], y: piece.position[1], z: piece.position[2] },
      rotation: { x: 0, y: piece.rotationY ?? 0, z: 0 },
      scale: { x: scale, y: scale, z: scale },
      envmap: "scene",
      envmapIntensity: 1,
      animations: {},
      renderMode: "default",
      plugins: [],
      enableAnimation: false,
      opacity: 1,
      enableRealTimeShadow: false,
      useTransparency: false,
      center: false,
      fixedTransform: true,
      collider: {
        enabled: true,
        rigidbodyType: "FIXED",
        colliderType: "MESH",
        isSensor: false,
        dynamicProps: { mass: 1, friction: 0.5, restitution: 0, linearDamping: 0, angularDamping: 0 },
      },
    };
  });
  return components;
}

export function selectLobbyTheme(requestedId?: string | null): LobbyTheme {
  if (requestedId) {
    const found = LOBBY_THEMES.find((theme) => theme.id === requestedId);
    if (found) return found;
  }
  if (LOBBY_THEMES.length === 1) return LOBBY_THEMES[0];
  const index = Math.floor(Math.random() * LOBBY_THEMES.length);
  return LOBBY_THEMES[index];
}
