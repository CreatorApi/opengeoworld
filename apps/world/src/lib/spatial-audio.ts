/**
 * Sons positionnés (coffre, drone, recherché) · PannerNode Web Audio.
 */
import { gameAudio } from "@/lib/game-audio";

export type WorldPos = { x: number; y: number; z: number };

function pannerAt(audio: AudioContext, pos: WorldPos, listener: WorldPos) {
  const panner = audio.createPanner();
  panner.panningModel = "HRTF";
  panner.distanceModel = "inverse";
  panner.refDistance = 4;
  panner.maxDistance = 80;
  panner.rolloffFactor = 1.1;
  panner.setPosition(pos.x, pos.y, pos.z);
  audio.listener.setPosition(listener.x, listener.y, listener.z);
  return panner;
}

function burst(
  kind: "chest" | "drone" | "wanted",
  pos: WorldPos,
  listener: WorldPos,
) {
  const audio = gameAudio();
  if (!audio) return;
  const master = audio.createGain();
  const pan = pannerAt(audio, pos, listener);
  master.connect(pan);
  pan.connect(audio.destination);
  const t0 = audio.currentTime;
  if (kind === "chest") {
    master.gain.value = 0.35;
    const osc = audio.createOscillator();
    osc.type = "square";
    osc.frequency.setValueAtTime(180, t0);
    osc.frequency.exponentialRampToValueAtTime(70, t0 + 0.18);
    const amp = audio.createGain();
    amp.gain.setValueAtTime(0.5, t0);
    amp.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
    osc.connect(amp);
    amp.connect(master);
    osc.start(t0);
    osc.stop(t0 + 0.24);
  } else if (kind === "drone") {
    master.gain.value = 0.22;
    const osc = audio.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(420, t0);
    osc.frequency.linearRampToValueAtTime(880, t0 + 0.4);
    const amp = audio.createGain();
    amp.gain.setValueAtTime(0.001, t0);
    amp.gain.exponentialRampToValueAtTime(0.35, t0 + 0.08);
    amp.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
    osc.connect(amp);
    amp.connect(master);
    osc.start(t0);
    osc.stop(t0 + 0.56);
  } else {
    master.gain.value = 0.4;
    const osc = audio.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(660, t0);
    osc.frequency.exponentialRampToValueAtTime(990, t0 + 0.12);
    osc.frequency.exponentialRampToValueAtTime(440, t0 + 0.5);
    const amp = audio.createGain();
    amp.gain.setValueAtTime(0.001, t0);
    amp.gain.exponentialRampToValueAtTime(0.45, t0 + 0.05);
    amp.gain.exponentialRampToValueAtTime(0.001, t0 + 0.7);
    osc.connect(amp);
    amp.connect(master);
    osc.start(t0);
    osc.stop(t0 + 0.72);
  }
}

export function playSpatialChest(pos: WorldPos, listener: WorldPos) {
  burst("chest", pos, listener);
}

export function playSpatialDrone(pos: WorldPos, listener: WorldPos) {
  burst("drone", pos, listener);
}

export function playSpatialWanted(pos: WorldPos, listener: WorldPos) {
  burst("wanted", pos, listener);
}
