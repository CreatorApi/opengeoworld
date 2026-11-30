/**
 * Metal impact for a pickaxe blow on a chest.
 * Generated in the browser: no audio file. Louder and lower as the chest wears out.
 * The last blow, the one that opens it, is longer and stronger.
 */

import { gameAudio } from "@/lib/game-audio";

function context(): AudioContext | null {
  return gameAudio();
}

function tone(audio: AudioContext, master: GainNode, start: number, frequency: number, gain: number, decay: number) {
  const osc = audio.createOscillator();
  const amp = audio.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(frequency, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, frequency * 0.5), start + decay);
  amp.gain.setValueAtTime(gain, start);
  amp.gain.exponentialRampToValueAtTime(0.001, start + decay);
  osc.connect(amp);
  amp.connect(master);
  osc.start(start);
  osc.stop(start + decay + 0.02);
}

/** `hit` is 1-based. `needed` is the number of blows that open the chest. */
export function playChestHit(hit: number, needed: number) {
  const audio = context();
  if (!audio) return;
  const blows = Math.max(1, Math.round(needed));
  const index = Math.min(blows, Math.max(1, Math.round(hit)));
  const finalHit = index >= blows;
  const wear = blows <= 1 ? 1 : (index - 1) / (blows - 1);
  const start = audio.currentTime;

  const master = audio.createGain();
  master.gain.setValueAtTime(finalHit ? 0.48 : 0.16 + wear * 0.16, start);
  master.connect(audio.destination);

  const duration = finalHit ? 0.46 : 0.09 + wear * 0.07;
  const length = Math.max(1, Math.floor(audio.sampleRate * duration));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const env = 1 - i / length;
    data[i] = (Math.random() * 2 - 1) * env * env;
  }
  const noise = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  noise.buffer = buffer;
  filter.type = "bandpass";
  filter.frequency.value = finalHit ? 380 : 1900 - wear * 980;
  filter.Q.value = finalHit ? 0.6 : 5 - wear * 2.5;
  noise.connect(filter);
  filter.connect(master);
  noise.start(start);

  const clang = finalHit ? 170 : 780 - wear * 340;
  tone(audio, master, start, clang, finalHit ? 0.5 : 0.2 + wear * 0.22, finalHit ? 0.55 : 0.14 + wear * 0.1);
  tone(audio, master, start, clang * 2.05, finalHit ? 0.22 : 0.1 + wear * 0.06, finalHit ? 0.32 : 0.1);
  if (finalHit) tone(audio, master, start, 82, 0.65, 0.62);
}
