/**
 * Pickaxe dig + footsteps · Web Audio only (no sample files).
 * Dig = crack pierre + clang métal · sec, court, percutant.
 */

import { gameAudio } from "@/lib/game-audio";

let stepSide = 0;
let stepCarry = 0;

function context(): AudioContext | null {
  return gameAudio();
}

/** Bruit filtré · attaque dure (pas de soft envelope longue). */
function crackNoise(
  audio: AudioContext,
  dest: AudioNode,
  start: number,
  duration: number,
  highpassHz: number,
  peak: number,
) {
  const length = Math.max(1, Math.floor(audio.sampleRate * duration));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    // Envelope très frontale · 80 % de l’énergie dans les 12 premiers ms.
    const t = i / length;
    const env = t < 0.12 ? 1 : Math.pow(1 - (t - 0.12) / 0.88, 2.4);
    let sample = (Math.random() * 2 - 1) * env;
    // Légère saturation · « claque » outil.
    sample = Math.tanh(sample * 2.4);
    data[i] = sample;
  }
  const source = audio.createBufferSource();
  const hp = audio.createBiquadFilter();
  const bp = audio.createBiquadFilter();
  const amp = audio.createGain();
  source.buffer = buffer;
  hp.type = "highpass";
  hp.frequency.setValueAtTime(highpassHz, start);
  hp.Q.value = 0.7;
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(highpassHz * 1.8, start);
  bp.Q.value = 1.4;
  amp.gain.setValueAtTime(peak, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + duration);
  source.connect(hp);
  hp.connect(bp);
  bp.connect(amp);
  amp.connect(dest);
  source.start(start);
  source.stop(start + duration + 0.02);
}

/** Résonance métallique · square/saw · decay ultra court. */
function metalRing(
  audio: AudioContext,
  dest: AudioNode,
  start: number,
  frequency: number,
  peak: number,
  decay: number,
  type: OscillatorType,
) {
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  const hp = audio.createBiquadFilter();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(180, frequency * 0.55), start + decay);
  hp.type = "highpass";
  hp.frequency.setValueAtTime(280, start);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(peak, start + 0.002);
  amp.gain.exponentialRampToValueAtTime(0.001, start + decay);
  osc.connect(hp);
  hp.connect(amp);
  amp.connect(dest);
  osc.start(start);
  osc.stop(start + decay + 0.02);
}

/**
 * Vrai coup de pioche · roche + fer.
 * Court (~90 ms) · aigus · pas de « nounours » grave.
 */
export function playPickaxeSwing() {
  const audio = context();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  const start = audio.currentTime;

  const master = audio.createGain();
  master.gain.setValueAtTime(0.95, start);
  master.connect(audio.destination);

  // 1) Craquement pierre / gravier (passe-haut).
  crackNoise(audio, master, start, 0.045, 1600, 0.85);
  crackNoise(audio, master, start, 0.028, 3200, 0.55);

  // 2) Clang tête de pioche (métal).
  metalRing(audio, master, start, 1850, 0.38, 0.055, "square");
  metalRing(audio, master, start, 2650, 0.22, 0.04, "sawtooth");
  metalRing(audio, master, start, 980, 0.2, 0.07, "triangle");

  // 3) Echo pierre sec (très court, pas un boom).
  metalRing(audio, master, start + 0.008, 540, 0.12, 0.05, "triangle");
}

/**
 * One soft step each stride, only while walking on the ground.
 */
export function updateFootsteps(dt: number, moving: boolean, grounded: boolean, flying: boolean, speed: number) {
  if (!moving || !grounded || flying || speed < 0.35) {
    stepCarry = 0;
    return;
  }
  stepCarry += speed * dt;
  const stride = speed > 5.2 ? 1.45 : 1.85;
  if (stepCarry < stride) return;
  stepCarry = 0;
  const audio = context();
  if (!audio) return;
  stepSide = 1 - stepSide;
  const start = audio.currentTime;
  crackNoise(audio, audio.destination, start, 0.06, stepSide === 0 ? 380 : 520, speed > 5.2 ? 0.18 : 0.12);
}
