/**
 * Metal impact when the pickaxe connects with a chest.
 * Sharp / bright · louder on the final smash blow.
 */

import { gameAudio } from "@/lib/game-audio";

function context(): AudioContext | null {
  return gameAudio();
}

function crack(
  audio: AudioContext,
  master: GainNode,
  start: number,
  duration: number,
  highpassHz: number,
  peak: number,
) {
  const length = Math.max(1, Math.floor(audio.sampleRate * duration));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const t = i / length;
    const env = t < 0.1 ? 1 : Math.pow(1 - (t - 0.1) / 0.9, 2.2);
    data[i] = Math.tanh((Math.random() * 2 - 1) * env * 2.6);
  }
  const noise = audio.createBufferSource();
  const hp = audio.createBiquadFilter();
  const amp = audio.createGain();
  noise.buffer = buffer;
  hp.type = "highpass";
  hp.frequency.value = highpassHz;
  amp.gain.setValueAtTime(peak, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + duration);
  noise.connect(hp);
  hp.connect(amp);
  amp.connect(master);
  noise.start(start);
  noise.stop(start + duration + 0.02);
}

function ring(
  audio: AudioContext,
  master: GainNode,
  start: number,
  frequency: number,
  gain: number,
  decay: number,
  type: OscillatorType = "square",
) {
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  const hp = audio.createBiquadFilter();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(200, frequency * 0.5), start + decay);
  hp.type = "highpass";
  hp.frequency.setValueAtTime(320, start);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.linearRampToValueAtTime(gain, start + 0.002);
  amp.gain.exponentialRampToValueAtTime(0.001, start + decay);
  osc.connect(hp);
  hp.connect(amp);
  amp.connect(master);
  osc.start(start);
  osc.stop(start + decay + 0.02);
}

/** `hit` is 1-based. `needed` is the number of blows that open the chest. */
export function playChestHit(hit: number, needed: number) {
  const audio = context();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  const blows = Math.max(1, Math.round(needed));
  const index = Math.min(blows, Math.max(1, Math.round(hit)));
  const finalHit = index >= blows;
  const wear = blows <= 1 ? 1 : (index - 1) / (blows - 1);
  const start = audio.currentTime;

  const master = audio.createGain();
  master.gain.setValueAtTime(finalHit ? 1.0 : 0.75 + wear * 0.15, start);
  master.connect(audio.destination);

  // Coffre bois/métal · crack aigu + ring.
  crack(audio, master, start, finalHit ? 0.12 : 0.04, finalHit ? 900 : 1800, finalHit ? 0.9 : 0.7);
  crack(audio, master, start, 0.025, 3400, 0.45);

  const base = finalHit ? 420 : 1400 - wear * 400;
  ring(audio, master, start, base, finalHit ? 0.55 : 0.35, finalHit ? 0.28 : 0.07, "square");
  ring(audio, master, start, base * 1.7, finalHit ? 0.28 : 0.18, finalHit ? 0.18 : 0.05, "sawtooth");
  ring(audio, master, start, base * 2.4, finalHit ? 0.16 : 0.1, finalHit ? 0.12 : 0.04, "triangle");

  if (finalHit) {
    // Smash final · résonance plus longue mais toujours métallique.
    ring(audio, master, start, 280, 0.4, 0.35, "triangle");
    crack(audio, master, start, 0.2, 600, 0.55);
  }
}
