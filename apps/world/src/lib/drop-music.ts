import { BASE_PATH } from "@/lib/utils";

/**
 * Frozen Desert, Daniel Michel (Dizzy Crow), CC0.
 * Signature of a Drop. Loops for the whole session. The m4a is the same
 * recording as the ogg, encoded so an iPhone can play it.
 */
const SRC = `${BASE_PATH}/audio/frozen-desert.m4a`;

let audio: HTMLAudioElement | null = null;
let unlockArmed = false;

function dropSession(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return Boolean(params.get("drop")) && params.get("view") !== "lobby";
}

function unlockOnFirstTouch() {
  if (unlockArmed || !audio) return;
  unlockArmed = true;
  const resume = () => {
    void audio?.play().catch(() => undefined);
    window.removeEventListener("pointerdown", resume);
  };
  window.addEventListener("pointerdown", resume);
}

/** Starts the loop once the Drop is on screen. Silent outside a Drop, and in the waiting room. */
export function startDropMusic() {
  if (!dropSession()) return;
  if (!audio) {
    audio = new Audio(SRC);
    audio.loop = true;
    audio.preload = "auto";
  }
  audio.volume = 0.34;
  void audio.play().then(() => {
    unlockArmed = false;
  }).catch(() => unlockOnFirstTouch());
}

export function stopDropMusic() {
  audio?.pause();
}
