/**
 * Coffre pirate joueur · GLB Quaternius CC0 (servi sous /world/models/coffres/).
 * Fallback procédural soigné (bois, cerclages fer, serrure, crâne) si le GLB rate.
 */
import {
  Box3,
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SRGBColorSpace,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BASE_PATH } from "@/lib/utils";

/** Échelle monde · visible à l’œil nu (~1 m de large). */
const CHEST_WORLD_SCALE = 1.35;

let template: Group | null = null;
let loadPromise: Promise<Group | null> | null = null;
const pendingHolders = new Set<Group>();

/** basePath Next = /world. Sans préfixe, le GLB répond 404 et le coffre procédural reste. */
function pirateChestUrl(): string {
  const configured = (BASE_PATH || "").replace(/\/$/, "");
  if (configured) return `${configured}/models/coffres/pirate-treasure-chest-closed-skull.glb`;
  if (typeof window !== "undefined" && window.location.pathname.includes("/world")) {
    return "/world/models/coffres/pirate-treasure-chest-closed-skull.glb";
  }
  return "/world/models/coffres/pirate-treasure-chest-closed-skull.glb";
}

function applyChestTextures(root: Object3D) {
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      const std = mat as MeshStandardMaterial;
      if (std?.map) {
        std.map.colorSpace = SRGBColorSpace;
        std.map.needsUpdate = true;
      }
    }
  });
}

function dressHolder(holder: Group, proto: Group) {
  holder.clear();
  const clone = proto.clone(true);
  holder.add(clone);
  holder.userData.lid = findLid(clone) ?? clone.userData.lid;
  holder.userData.glb = true;
}

function matWood(hex: number, roughness = 0.82) {
  return new MeshStandardMaterial({
    color: hex,
    roughness,
    metalness: 0.04,
  });
}

function matIron(hex = 0xc5ced8) {
  return new MeshStandardMaterial({
    color: hex,
    metalness: 0.85,
    roughness: 0.28,
  });
}

function matGold(hex = 0xd4a017) {
  return new MeshStandardMaterial({
    color: hex,
    metalness: 0.9,
    roughness: 0.35,
  });
}

/** Fallback · coffre pirate crédible (pas un cube). */
function proceduralChest(): Group {
  const group = new Group();
  const woodDark = matWood(0x5c3a1e, 0.88);
  const woodMid = matWood(0x8b5a2b, 0.78);
  const woodLid = matWood(0x6e431f, 0.8);
  const iron = matIron();
  const ironDark = matIron(0x6b7280);
  const gold = matGold();
  const bone = new MeshStandardMaterial({ color: 0xe7e0d0, roughness: 0.55, metalness: 0.05 });
  const hole = new MeshStandardMaterial({ color: 0x141820, metalness: 0.35, roughness: 0.55 });

  // Caisse
  const body = new Mesh(new BoxGeometry(0.95, 0.42, 0.58), woodMid);
  body.position.y = 0.21;
  body.name = "chest_body";
  group.add(body);

  // Planches façade (relief bois)
  for (const y of [0.08, 0.2, 0.32]) {
    const plank = new Mesh(new BoxGeometry(0.92, 0.04, 0.02), woodDark);
    plank.position.set(0, y, 0.3);
    group.add(plank);
  }

  // Couvercle bombé
  const lid = new Group();
  lid.name = "chest_lid";
  const lidBase = new Mesh(new BoxGeometry(0.95, 0.08, 0.58), woodLid);
  lidBase.position.y = 0.04;
  const lidDome = new Mesh(
    new SphereGeometry(0.29, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    woodLid,
  );
  lidDome.scale.set(1.68, 0.85, 1.02);
  lidDome.position.y = 0.08;
  lid.add(lidBase, lidDome);
  lid.position.y = 0.42;
  group.add(lid);

  // Cerclages fer verticaux
  for (const x of [-0.28, 0, 0.28]) {
    const band = new Mesh(new BoxGeometry(0.05, 0.44, 0.62), iron);
    band.position.set(x, 0.21, 0);
    group.add(band);
    const lidBand = new Mesh(new BoxGeometry(0.045, 0.12, 0.5), ironDark);
    lidBand.position.set(x, 0.08, 0);
    lid.add(lidBand);
  }

  // Cerclage horizontal
  const hoop = new Mesh(new BoxGeometry(0.98, 0.045, 0.62), iron);
  hoop.position.y = 0.38;
  group.add(hoop);

  // Serrure + plaque
  const plate = new Mesh(new BoxGeometry(0.16, 0.18, 0.045), iron);
  plate.position.set(0, 0.22, 0.31);
  const keyhole = new Mesh(new CylinderGeometry(0.02, 0.02, 0.06, 10), hole);
  keyhole.rotation.x = Math.PI / 2;
  keyhole.position.set(0, 0.24, 0.335);
  const lockRing = new Mesh(new TorusGeometry(0.035, 0.008, 8, 16), gold);
  lockRing.position.set(0, 0.18, 0.34);
  group.add(plate, keyhole, lockRing);

  // Coins métalliques
  for (const [x, z] of [
    [-0.44, 0.26],
    [0.44, 0.26],
    [-0.44, -0.26],
    [0.44, -0.26],
  ] as const) {
    const corner = new Mesh(new BoxGeometry(0.08, 0.42, 0.08), ironDark);
    corner.position.set(x, 0.21, z);
    group.add(corner);
  }

  // Crâne pirate (décor dessus)
  const skull = new Mesh(new SphereGeometry(0.09, 12, 10), bone);
  skull.position.set(0, 0.22, 0.02);
  skull.scale.set(1, 1.15, 0.9);
  const jaw = new Mesh(new BoxGeometry(0.1, 0.035, 0.06), bone);
  jaw.position.set(0, 0.14, 0.04);
  lid.add(skull, jaw);
  for (const x of [-0.03, 0.03]) {
    const eye = new Mesh(new SphereGeometry(0.018, 8, 8), hole);
    eye.position.set(x, 0.23, 0.08);
    lid.add(eye);
  }

  // Poignées latérales
  for (const x of [-0.5, 0.5]) {
    const handle = new Mesh(new TorusGeometry(0.06, 0.012, 8, 16, Math.PI), iron);
    handle.rotation.z = x > 0 ? -Math.PI / 2 : Math.PI / 2;
    handle.position.set(x * 0.92, 0.22, 0);
    group.add(handle);
  }

  group.userData.lid = lid;
  group.userData.procedural = true;
  return group;
}

function findLid(root: Object3D): Object3D | null {
  let lid: Object3D | null = null;
  let bestY = -Infinity;
  root.traverse((node) => {
    const name = node.name.toLowerCase();
    if (name.includes("lid") || name.includes("top") || name.includes("cover")) {
      lid = node;
    }
    if (node !== root && "position" in node && node.position.y > bestY) {
      bestY = node.position.y;
      if (!lid) lid = node;
    }
  });
  return lid;
}

function sceneHasName(scene: Object3D, test: (name: string) => boolean): boolean {
  let found = false;
  scene.traverse((node) => {
    if (test(node.name)) found = true;
  });
  return found;
}

/** Le crâne est dans une autre scène du GLB · le poser sur le couvercle, sous le bandana. */
function seatSkullOnLid(root: Group, skull: Object3D) {
  root.updateWorldMatrix(true, true);
  let chest: Object3D | null = null;
  root.traverse((node) => {
    if (!chest && /chest/i.test(node.name) && node !== root) chest = node;
  });
  if (!chest) return;
  const chestBox = new Box3().setFromObject(chest);
  const skullBox = new Box3().setFromObject(skull);
  if (chestBox.isEmpty() || skullBox.isEmpty()) return;
  const chestCenter = chestBox.getCenter(new Vector3());
  const skullCenter = skullBox.getCenter(new Vector3());
  skull.position.x += chestCenter.x - skullCenter.x;
  skull.position.z += chestCenter.z - skullCenter.z;
  skull.position.y += chestBox.max.y - skullBox.min.y;
  skull.updateWorldMatrix(true, true);
}

function prepareTemplate(root: Group): Group {
  root.traverse((node) => {
    node.castShadow = true;
    node.receiveShadow = true;
  });
  root.scale.setScalar(CHEST_WORLD_SCALE);
  root.userData.lid = findLid(root) ?? root.userData.lid;
  return root;
}

export function preloadPirateChest(): Promise<Group | null> {
  if (template && !template.userData.procedural) return Promise.resolve(template);
  if (loadPromise) return loadPromise;
  loadPromise = new Promise((resolve) => {
    const loader = new GLTFLoader();
    loader.load(
      pirateChestUrl(),
      (gltf) => {
        const box = new Group();
        // Le GLB a plusieurs scènes · coffre, crâne, et parfois les pièces seules.
        const scenes = gltf.scenes?.length ? gltf.scenes : [gltf.scene];
        const chestScene =
          scenes.find((scene) => sceneHasName(scene, (name) => /chest/i.test(name))) ?? gltf.scene;
        const skullScene = scenes.find((scene) =>
          sceneHasName(scene, (name) => name === "Prop_Skull"),
        );
        box.add(chestScene);
        if (skullScene && skullScene !== chestScene) {
          box.add(skullScene);
          seatSkullOnLid(box, skullScene);
        }
        let lid: Object3D | null = null;
        chestScene.traverse((node) => {
          if (!lid && /chest/i.test(node.name)) lid = node;
        });
        box.userData.lid = lid ?? findLid(chestScene);
        applyChestTextures(box);
        template = prepareTemplate(box);
        template.userData.glb = true;
        for (const holder of pendingHolders) dressHolder(holder, template);
        pendingHolders.clear();
        resolve(template);
      },
      undefined,
      () => {
        loadPromise = null;
        resolve(null);
      },
    );
  });
  return loadPromise;
}

export function makePirateChestMesh(): Group {
  const holder = new Group();
  holder.name = "pirate_chest";
  if (template && !template.userData.procedural) {
    dressHolder(holder, template);
    return holder;
  }
  const placeholder = prepareTemplate(proceduralChest());
  holder.add(placeholder);
  holder.userData.lid = placeholder.userData.lid;
  pendingHolders.add(holder);
  void preloadPirateChest().then((proto) => {
    if (!proto || proto.userData.procedural) {
      pendingHolders.delete(holder);
      return;
    }
    dressHolder(holder, proto);
    pendingHolders.delete(holder);
  });
  return holder;
}

export type TargetLootKind = "diamond" | "gift_card" | "shop";

const LOOT_URL = {
  coin: `${BASE_PATH}/models/loot/coin.glb`,
  diamond: `${BASE_PATH}/models/loot/diamond.glb`,
  gift_card: `${BASE_PATH}/models/loot/gift-card.glb`,
  shop: `${BASE_PATH}/models/loot/shop-item.glb`,
} as const;

const lootTemplates = new Map<string, Group>();
let lootLoad: Promise<void> | null = null;

function fitLoot(root: Object3D, size: number) {
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  const dim = box.getSize(new Vector3());
  const longest = Math.max(dim.x, dim.y, dim.z, 0.0001);
  root.scale.multiplyScalar(size / longest);
  root.updateWorldMatrix(true, true);
  const fitted = new Box3().setFromObject(root);
  const center = fitted.getCenter(new Vector3());
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= fitted.min.y;
  root.traverse((node) => {
    node.castShadow = true;
    node.receiveShadow = true;
  });
}

function loadLootTemplate(key: keyof typeof LOOT_URL, size: number): Promise<void> {
  if (lootTemplates.has(key)) return Promise.resolve();
  return new Promise((resolve) => {
    new GLTFLoader().load(
      LOOT_URL[key],
      (gltf) => {
        const root = new Group();
        root.add(gltf.scene);
        fitLoot(root, size);
        lootTemplates.set(key, root);
        resolve();
      },
      undefined,
      () => resolve(),
    );
  });
}

/** Précharge pièces, diamant, carte et objet boutique. */
export function preloadLootModels(): Promise<void> {
  if (lootLoad) return lootLoad;
  lootLoad = Promise.all([
    loadLootTemplate("coin", 0.42),
    loadLootTemplate("diamond", 0.46),
    loadLootTemplate("gift_card", 0.72),
    loadLootTemplate("shop", 0.5),
  ]).then(() => undefined);
  return lootLoad;
}

function cloneLoot(key: string): Group | null {
  const proto = lootTemplates.get(key);
  if (!proto) return null;
  const holder = new Group();
  holder.add(proto.clone(true));
  return holder;
}

/** Pièces d’or · coffre ordinaire. */
export function makeCoinLootMesh(): Group | null {
  const pile = new Group();
  pile.name = "loot_coins";
  for (let i = 0; i < 3; i += 1) {
    const coin = cloneLoot("coin");
    if (!coin) return null;
    coin.position.set((i - 1) * 0.16, i * 0.03, (i % 2) * 0.05);
    coin.rotation.y = i * 0.7;
    pile.add(coin);
  }
  return pile;
}

/** Butin du coffre recherché · modèles téléchargés, pas de géométrie inventée. */
export function makeTargetLootMesh(kind: TargetLootKind): Group | null {
  const mesh = cloneLoot(kind);
  if (!mesh) return null;
  mesh.name = `loot_${kind}`;
  return mesh;
}

/** Couvercle qui s’ouvre puis le coffre disparaît. */
export function tickChestOpenDisappear(mesh: Object3D, dt: number): boolean {
  const t = (Number(mesh.userData.openT) || 0) + dt * 1.8;
  mesh.userData.openT = t;
  const lid = mesh.userData.lid as Object3D | undefined;
  if (lid) lid.rotation.x = -Math.min(1.4, t * 2.2);
  const scale = t < 0.55 ? 1 : Math.max(0, 1 - (t - 0.55) / 0.45);
  mesh.scale.setScalar(scale);
  return t >= 1;
}
