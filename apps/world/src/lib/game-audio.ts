/**
 * One Web Audio context for footsteps, the pickaxe swing and the chest hit.
 * On iPhone it stays silent until unlockGameAudio() runs inside a touch.
 */

let audioContext: AudioContext | null = null;

export function gameAudio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Audio = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Audio) return null;
  if (!audioContext) audioContext = new Audio();
  return audioContext;
}

/** Call from a pointer handler. Later steps and swings can then be heard. */
export function unlockGameAudio() {
  const audio = gameAudio();
  if (!audio) return;
  if (audio.state === "suspended") void audio.resume();
  const buffer = audio.createBuffer(1, 1, audio.sampleRate);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  source.start();
}
