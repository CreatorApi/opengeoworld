/**
 * Coffre pirate joueur · GLB Quaternius CC0 (servi sous /world/models/coffres/).
 * Fallback procédural soigné (bois, cerclages fer, serrure, crâne) si le GLB rate.
 */
import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  TorusGeometry,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BASE_PATH } from "@/lib/utils";

/** URL Next · basePath=/world → /world/models/coffres/... */
const PIRATE_URL = `${BASE_PATH}/models/coffres/pirate-treasure-chest-skull.glb`;
/** Échelle monde · visible à l’œil nu (~1 m de large). */
const CHEST_WORLD_SCALE = 1.35;

let template: Group | null = null;
let loadPromise: Promise<Group | null> | null = null;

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
  if (template) return Promise.resolve(template);
  if (loadPromise) return loadPromise;
  loadPromise = new Promise((resolve) => {
    const loader = new GLTFLoader();
    loader.load(
      PIRATE_URL,
      (gltf) => {
        const box = new Group();
        box.add(gltf.scene);
        box.userData.lid = findLid(gltf.scene);
        template = prepareTemplate(box);
        resolve(template);
      },
      undefined,
      () => {
        template = prepareTemplate(proceduralChest());
        resolve(template);
      },
    );
  });
  return loadPromise;
}

export function makePirateChestMesh(): Group {
  const holder = new Group();
  holder.name = "pirate_chest";
  if (template) {
    const clone = template.clone(true);
    holder.add(clone);
    holder.userData.lid = findLid(clone) ?? clone.userData.lid;
    return holder;
  }
  const placeholder = prepareTemplate(proceduralChest());
  holder.add(placeholder);
  holder.userData.lid = placeholder.userData.lid;
  void preloadPirateChest().then((proto) => {
    if (!proto || proto.userData.procedural) return;
    holder.clear();
    const clone = proto.clone(true);
    holder.add(clone);
    holder.userData.lid = findLid(clone) ?? clone.userData.lid;
  });
  return holder;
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
