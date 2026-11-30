/**
 * Pickaxe swing and footsteps, generated in the browser.
 * Kept under the Drop music, loud enough to read on a phone.
 */

import { gameAudio } from "@/lib/game-audio";

let stepSide = 0;
let stepCarry = 0;

function context(): AudioContext | null {
  return gameAudio();
}

function noiseBurst(audio: AudioContext, start: number, duration: number, frequency: number, q: number, gain: number) {
  const length = Math.max(1, Math.floor(audio.sampleRate * duration));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const env = 1 - i / length;
    data[i] = (Math.random() * 2 - 1) * env * env;
  }
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const amp = audio.createGain();
  source.buffer = buffer;
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(frequency, start);
  filter.Q.value = q;
  amp.gain.setValueAtTime(gain, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + duration);
  source.connect(filter);
  filter.connect(amp);
  amp.connect(audio.destination);
  source.start(start);
  source.stop(start + duration + 0.02);
}

/** Air and a dull knock, when the pickaxe comes down. The chest adds its own metal hit. */
export function playPickaxeSwing() {
  const audio = context();
  if (!audio) return;
  const start = audio.currentTime;
  noiseBurst(audio, start, 0.12, 1400, 0.7, 0.22);
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(210, start + 0.02);
  osc.frequency.exponentialRampToValueAtTime(90, start + 0.09);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(0.32, start + 0.025);
  amp.gain.exponentialRampToValueAtTime(0.001, start + 0.12);
  osc.connect(amp);
  amp.connect(audio.destination);
  osc.start(start);
  osc.stop(start + 0.14);
}

/**
 * One soft step each stride, only while walking on the ground.
 * `speed` is horizontal, in metres per second.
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
  const pitch = stepSide === 0 ? 480 : 620;
  noiseBurst(audio, start, 0.08, pitch, 0.8, speed > 5.2 ? 0.2 : 0.15);
}
