/**
 * Vérifie les bbox des coques équipement vs proportions VRM locales.
 * Miroir des géométries / GEAR_FIT de game-script.ts (à tenir aligné).
 */
import {
  Box3,
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Vector3,
} from "three";

const GEAR_FIT = {
  helmet: 1.06,
  torso: 1.05,
  sleeve: 1.07,
  pants: 1.06,
  boots: 1.08,
};

/** Références VRM human ≈1 (demi-largeur / rayon local). */
const VRM_REF = {
  headRadius: 0.11,
  chestHalfWidth: 0.16,
  armRadius: 0.045,
  upperLegRadius: 0.065,
  lowerLegRadius: 0.055,
  footLength: 0.18,
};

const mat = new MeshBasicMaterial();

function bboxSize(root) {
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root);
  const size = new Vector3();
  box.getSize(size);
  return { x: size.x, y: size.y, z: size.z };
}

function makeHelmet() {
  const group = new Group();
  const dome = new Mesh(
    new SphereGeometry(0.132, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52),
    mat,
  );
  dome.position.y = 0.045;
  const brim = new Mesh(new BoxGeometry(0.22, 0.022, 0.085), mat);
  brim.position.set(0, 0.012, 0.09);
  group.add(dome, brim);
  group.scale.setScalar(GEAR_FIT.helmet);
  return group;
}

function makeCoatBody() {
  const group = new Group();
  const chest = new Mesh(new CylinderGeometry(0.135, 0.118, 0.24, 16), mat);
  chest.scale.set(1.38, 1, 0.82);
  chest.position.y = 0.09;
  const belly = new Mesh(new CylinderGeometry(0.118, 0.13, 0.22, 16), mat);
  belly.scale.set(1.3, 1, 0.8);
  belly.position.y = -0.11;
  const hem = new Mesh(new CylinderGeometry(0.132, 0.138, 0.07, 16), mat);
  hem.scale.set(1.32, 1, 0.82);
  hem.position.y = -0.24;
  group.add(chest, belly, hem);
  group.scale.setScalar(GEAR_FIT.torso);
  return group;
}

function makeSleeve(length) {
  const group = new Group();
  group.add(new Mesh(new CylinderGeometry(0.058, 0.052, length, 12), mat));
  group.scale.setScalar(GEAR_FIT.sleeve);
  return group;
}

function makeLimbTube(radius, length) {
  const group = new Group();
  group.add(new Mesh(new CylinderGeometry(radius * 0.92, radius, length, 12), mat));
  group.scale.setScalar(GEAR_FIT.pants);
  return group;
}

function makePantsWaist() {
  const group = new Group();
  const waist = new Mesh(new CylinderGeometry(0.145, 0.155, 0.11, 14), mat);
  waist.scale.set(1.18, 1, 0.85);
  group.add(waist);
  group.scale.setScalar(GEAR_FIT.pants);
  return group;
}

function makeBoot() {
  const group = new Group();
  const ankle = new Mesh(new CylinderGeometry(0.05, 0.055, 0.09, 10), mat);
  ankle.position.y = 0.03;
  const sole = new Mesh(new BoxGeometry(0.105, 0.036, 0.185), mat);
  sole.position.set(0, -0.015, 0.04);
  const toe = new Mesh(new BoxGeometry(0.095, 0.042, 0.078), mat);
  toe.position.set(0, -0.005, 0.11);
  group.add(ankle, sole, toe);
  group.scale.setScalar(GEAR_FIT.boots);
  return group;
}

function check(name, size, rules) {
  const fails = [];
  for (const [axis, [min, max]] of Object.entries(rules)) {
    const v = size[axis];
    if (v < min || v > max) {
      fails.push(`${axis}=${v.toFixed(3)} hors [${min}, ${max}]`);
    }
  }
  const status = fails.length ? "FAIL" : "OK";
  console.log(
    `${status} · ${name} · ${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)}` +
      (fails.length ? ` · ${fails.join("; ")}` : ""),
  );
  return fails.length === 0;
}

let ok = true;
ok =
  check("helmet (head)", bboxSize(makeHelmet()), {
    // diamètre tête shell ~ 2*0.11*1.06 ≈ 0.23 · max < 0.32 (pas bol géant)
    x: [0.2, 0.32],
    y: [0.1, 0.22],
    z: [0.18, 0.32],
  }) && ok;

ok =
  check("coat torso", bboxSize(makeCoatBody()), {
    // demi-largeur cible ~0.18–0.22 → full width 0.36–0.44
    x: [0.32, 0.48],
    y: [0.4, 0.65],
    z: [0.2, 0.38],
  }) && ok;

ok =
  check("sleeve upper", bboxSize(makeSleeve(0.28)), {
    x: [0.09, 0.15],
    y: [0.25, 0.35],
    z: [0.09, 0.15],
  }) && ok;

ok =
  check("pants thigh", bboxSize(makeLimbTube(0.072, 0.4)), {
    x: [0.12, 0.2],
    y: [0.35, 0.48],
    z: [0.12, 0.2],
  }) && ok;

ok =
  check("pants calf", bboxSize(makeLimbTube(0.058, 0.36)), {
    x: [0.1, 0.17],
    y: [0.32, 0.42],
    z: [0.1, 0.17],
  }) && ok;

ok =
  check("pants waist", bboxSize(makePantsWaist()), {
    x: [0.28, 0.42],
    y: [0.09, 0.16],
    z: [0.2, 0.32],
  }) && ok;

ok =
  check("boot", bboxSize(makeBoot()), {
    x: [0.09, 0.16],
    y: [0.1, 0.18],
    z: [0.18, 0.3],
  }) && ok;

console.log("\nGEAR_FIT", GEAR_FIT);
console.log("VRM_REF", VRM_REF);
console.log(
  "\nRatios shell/body (approx):",
  `\n  helmet diam/head=${(bboxSize(makeHelmet()).x / (VRM_REF.headRadius * 2)).toFixed(2)}`,
  `\n  coat width/chest=${(bboxSize(makeCoatBody()).x / (VRM_REF.chestHalfWidth * 2)).toFixed(2)}`,
  `\n  sleeve/arm=${(bboxSize(makeSleeve(0.28)).x / 2 / VRM_REF.armRadius).toFixed(2)}`,
  `\n  thigh/leg=${(bboxSize(makeLimbTube(0.072, 0.4)).x / 2 / VRM_REF.upperLegRadius).toFixed(2)}`,
  `\n  bootLen/foot=${(bboxSize(makeBoot()).z / VRM_REF.footLength).toFixed(2)}`,
);

if (!ok) {
  console.error("\nverify-gear-fit: FAILED");
  process.exit(1);
}
console.log("\nverify-gear-fit: ALL OK · every bag equip category checked");
