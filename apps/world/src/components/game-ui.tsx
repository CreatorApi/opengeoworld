"use client";

import { useEffect, useState } from "react";
import { startDropMusic, stopDropMusic } from "@/lib/drop-music";
import { unlockGameAudio } from "@/lib/game-audio";
import { gameStore } from "@/lib/game-store";
import { activateDroneLoot, startGame, swingPickaxe } from "@/lib/game-script";
import { DRONE_LOOT_USE_SECONDS } from "@/lib/droneLoot";
import { useStore } from "@/hooks/use-store";
import { JumpButton, isTouchScreen } from "./jump-button";
import { RnHudTouchBridge } from "./rn-hud-touch-bridge";
import { useParentSafeArea } from "./touch-joystick";

function StartScreen() {
  const state = useStore(gameStore);
  // after hydration: the page is pre-rendered without knowing the device
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(isTouchScreen()), []);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("autostart") !== "1") return;
    const timer = window.setInterval(() => {
      if (gameStore.state.started) {
        window.clearInterval(timer);
        return;
      }
      startGame();
    }, 400);
    return () => window.clearInterval(timer);
  }, []);

  if (state.started) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col cursor-pointer"
      onClick={() => startGame()}
    >
      <div className="bg-black/80 py-5" />
      <div className="flex-1" />
      <div className="bg-black/80 py-5 text-center text-white text-xl">
        <em className="font-bold not-italic italic">{touch ? "Tap" : "Click"}</em> to start!
      </div>
    </div>
  );
}

function PauseIndicator() {
  const state = useStore(gameStore);

  if (!state.paused) return null;

  return (
    <div className="fixed inset-0 flex items-center justify-center z-50 bg-black/50 pointer-events-none">
      <div className="text-white text-4xl font-bold">PAUSED</div>
    </div>
  );
}

function FlyIndicator() {
  const state = useStore(gameStore);
  const [touch, setTouch] = useState(false);
  /** Tip transport · flash à l’arrivée puis fondu (plus permanent). */
  const [arrivalTip, setArrivalTip] = useState<"hidden" | "shown" | "fading">("hidden");
  useEffect(() => setTouch(isTouchScreen()), []);

  useEffect(() => {
    if (!state.started || state.paused || !state.pickupMode) {
      setArrivalTip("hidden");
      return;
    }
    // Après les cartes Créateur / Quartier · tip transport court puis fondu.
    const intro = state.zoneIntro;
    let delay = 400;
    if (intro?.creator) delay += 1700 + 840;
    if (intro?.zone) delay += 2600 + 840;
    const showAt = window.setTimeout(() => setArrivalTip("shown"), delay);
    const fadeAt = window.setTimeout(() => setArrivalTip("fading"), delay + 2600);
    const hideAt = window.setTimeout(() => setArrivalTip("hidden"), delay + 3400);
    return () => {
      window.clearTimeout(showAt);
      window.clearTimeout(fadeAt);
      window.clearTimeout(hideAt);
    };
  }, [state.started, state.paused, state.pickupMode, state.zoneIntro]);

  const safe = useParentSafeArea();

  if (!state.started || state.paused) return null;

  const activePower =
    state.pickupMode && state.powerKind === "fly" ? (
      <div className="rounded-full bg-sky-500/85 px-4 py-1.5 text-sm font-semibold text-white shadow whitespace-nowrap">
        {`Drone · ${state.powerSeconds} s`}
      </div>
    ) : state.pickupMode && state.powerKind === "sprint" ? (
      <div className="rounded-full bg-black/45 px-3 py-1 text-xs text-white/85 whitespace-nowrap">
        {`Course · ${state.powerSeconds} s`}
      </div>
    ) : null;

  const arrivalChip =
    state.pickupMode && state.powerKind === "none" && arrivalTip !== "hidden" ? (
      <div
        className="rounded-full bg-black/45 px-3 py-1 text-xs text-white/85 whitespace-nowrap transition-opacity duration-700 ease-out"
        style={{ opacity: arrivalTip === "fading" ? 0 : 1 }}
      >
        {`À pied · chaussures 10 s · drone butin ${DRONE_LOOT_USE_SECONDS} s au clic`}
      </div>
    ) : null;

  const otherChip = !state.pickupMode ? (
    state.lobby ? (
      <div className="rounded-full bg-black/45 px-3 py-1 text-xs text-white/85 whitespace-nowrap">
        {touch ? "Joystick pour marcher" : "ZQSD ou flèches pour marcher"}
      </div>
    ) : state.flying ? (
      <div className="rounded-full bg-sky-500/85 px-4 py-1.5 text-sm font-semibold text-white shadow whitespace-nowrap">
        {touch ? "DRONE · ▲ ▼ height · Land to walk" : "DRONE · Space up · Shift down · F to land"}
      </div>
    ) : (
      <div className="rounded-full bg-black/45 px-3 py-1 text-xs text-white/85 whitespace-nowrap">
        {touch ? "Fly for the drone" : "Press F for the drone"}
      </div>
    )
  ) : null;

  const chip = activePower ?? arrivalChip ?? otherChip;
  if (!chip) return null;

  // Sous intro quartier compacte (~48+36) · tip transport plus bas.
  return (
    <div
      className={`fixed z-40 pointer-events-none select-none ${touch ? "left-3" : "left-1/2 -translate-x-1/2"}`}
      style={{ top: Math.max(12, safe.top + 8) + 96 }}
    >
      {chip}
    </div>
  );
}

function DiamondBasket() {
  const state = useStore(gameStore);
  const safe = useParentSafeArea();
  if (!state.started || !state.pickaxe) return null;
  const canActivateDrone =
    state.droneCharges > 0 && state.powerKind === "none" && state.powerSeconds <= 0;
  /**
   * Le pill « Panier · 💎 » est dans le HUD RN (4ᵉ chip, ex-soleil).
   * Ici : bouton drone seulement (sous la barre chips RN).
   */
  const showDrone = state.droneCharges > 0 || state.powerKind === "fly";
  if (!showDrone) return null;
  return (
    <div
      className="pointer-events-auto fixed z-40 flex flex-col items-end gap-2"
      style={{ top: Math.max(64, safe.top + 52), right: Math.max(12, safe.right + 12) }}
    >
      <button
        type="button"
        disabled={!canActivateDrone}
        className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${
          canActivateDrone
            ? "border-sky-300/60 bg-sky-600/90 text-white"
            : "border-white/20 bg-black/50 text-white/60"
        }`}
        onClick={() => {
          if (!canActivateDrone) return;
          unlockGameAudio();
          activateDroneLoot();
        }}
      >
        {state.powerKind === "fly"
          ? `Drone · ${state.powerSeconds} s`
          : `Drone +${state.droneCharges}`}
      </button>
    </div>
  );
}

/**
 * Fiche perso : bouton RN CharacterAvatarFab (city playfield), pas ici.
 * Évite le doublon / mauvais placement safe-area dans l’iframe OGW.
 */

function Pickaxe() {
  const state = useStore(gameStore);
  const safe = useParentSafeArea();
  if (!state.started || !state.pickaxe) return null;
  const label = state.pickaxeNear
    ? `Frapper · ${state.pickaxeBlowsLeft} coup${state.pickaxeBlowsLeft > 1 ? "s" : ""}`
    : "Frapper";
  return (
    <button
      type="button"
      className="pointer-events-auto fixed z-40 rounded-full border border-white/30 bg-black/55 px-3 py-2 text-sm font-semibold text-white"
      style={{ right: Math.max(16, safe.right + 12), bottom: Math.max(120, safe.bottom + 108), touchAction: "none" }}
      onPointerDown={(event) => { event.preventDefault(); unlockGameAudio(); swingPickaxe(); }}
    >
      {label}
    </button>
  );
}

function ChestAndCredits() {
  const state = useStore(gameStore);
  const safe = useParentSafeArea();
  const [dropWalk, setDropWalk] = useState(false);
  useEffect(() => {
    setDropWalk(new URLSearchParams(window.location.search).get("autostart") === "1");
  }, []);
  if (!state.started) return null;

  return (
    <div
      className="fixed left-3 right-3 z-40 pointer-events-none text-center text-[11px] leading-snug text-white/90"
      style={{ top: Math.max(12, safe.top + 8) }}
    >
      {state.lobby ? (
        <div className="mb-1 inline-block rounded-full bg-black/55 px-3 py-1">Salon d’attente</div>
      ) : state.pickupMode ? (
        state.foundBanner ? (
          <div className="mb-1 mr-28 inline-block max-w-full truncate rounded-full bg-black/60 px-2.5 py-0.5 text-[13px] font-medium leading-5 text-white">
            {state.foundBanner}
          </div>
        ) : null
      ) : (
        <div className="mb-1 inline-block rounded-full bg-black/55 px-3 py-1">
          {state.chestFound ? "Coffre trouvé" : "Coffre doré : quelques mètres à l’est du départ"}
        </div>
      )}
      {state.podium ? (
        <div className="mx-auto mt-2 max-w-sm rounded-2xl bg-black/75 px-4 py-3 text-left text-white">
          <div className="mb-2 text-center text-sm font-bold">Podium</div>
          {["Couronne", "Médaille", "Étoile"].map((badge, index) => {
            const row = state.podium?.find((entry) => entry.place === index + 1);
            return (
              <div key={badge} className="flex items-center justify-between gap-3 py-1 text-sm">
                <span className="text-white/70">{index + 1}. {badge}</span>
                <span className="min-w-0 flex-1 truncate text-right font-semibold">
                  {row ? row.name : "Place libre"}
                </span>
                <span className="tabular-nums text-white/80">{row ? `${row.points} pts` : ""}</span>
              </div>
            );
          })}
        </div>
      ) : null}
      {dropWalk ? null : (
        <div className="rounded bg-black/45 px-2 py-1">
          OpenGeoWorld © 2026 Urban Geo Analytics, MIT · awe © 2026 oncyberio, MIT · IGN, Licence Ouverte · © OpenStreetMap
        </div>
      )}
    </div>
  );
}

function ZoneTitle() {
  const state = useStore(gameStore);
  const safe = useParentSafeArea();
  const intro = state.zoneIntro;
  const [slide, setSlide] = useState<"creator" | "zone" | null>(null);
  const [visible, setVisible] = useState(false);

  const creatorName = intro?.creator?.trim() ?? "";
  const placeName = intro?.zone?.trim() ?? "";

  useEffect(() => {
    if (!state.started || state.lobby || !intro) return;
    if (!creatorName && !placeName) return;
    const FADE_MS = 700;
    const plan: { at: number; slide: "creator" | "zone" | null; shown: boolean }[] = [];
    let at = 0;
    const queue = (which: "creator" | "zone", hold: number) => {
      plan.push({ at, slide: which, shown: false });
      plan.push({ at: at + 40, slide: which, shown: true });
      at += 40 + hold;
      plan.push({ at, slide: which, shown: false });
      at += FADE_MS;
    };
    if (creatorName) queue("creator", 2200);
    if (placeName) queue("zone", 2600);
    plan.push({ at, slide: null, shown: false });
    const timers = plan.map((step) =>
      window.setTimeout(() => {
        setSlide(step.slide);
        setVisible(step.shown);
      }, step.at),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [state.started, state.lobby, intro, creatorName, placeName]);

  if (!state.started || !intro || (!creatorName && !placeName) || !slide) return null;
  // Vide entre tête du perso (centre écran) et barre « Dire quelque chose » · sous le fil chat.
  const chatTop = Math.max(0, safe.top) + 52 + 40;
  const streamBottom = chatTop + 120;
  const inputBottom = streamBottom + 6 + 32;
  const viewH = typeof window !== "undefined" ? window.innerHeight : 700;
  const headBand = viewH * 0.4;
  const belowInputGap = 54;
  const voidMid =
    inputBottom +
    belowInputGap +
    Math.max(8, (headBand - inputBottom - belowInputGap) * 0.35);
  const bannerTop = Math.round(
    Math.max(streamBottom + 10, voidMid, inputBottom + belowInputGap),
  );
  return (
    <div
      className="trosor-zone-intro pointer-events-none fixed z-40 w-[min(300px,90vw)] transition-all duration-700 ease-out"
      style={{
        top: bannerTop,
        left: "50%",
        right: "auto",
        opacity: visible ? 1 : 0,
        transform: visible
          ? "translateX(-50%) translateY(0)"
          : "translateX(-50%) translateY(8px)",
      }}
    >
      <div className="w-full rounded-xl border border-white/20 bg-gradient-to-r from-violet-950/80 via-slate-900/75 to-violet-950/80 px-4 py-2 text-center shadow-[0_10px_28px_rgba(0,0,0,0.38)] backdrop-blur-md">
        <p className="truncate text-[11px] leading-snug text-white/95">
          {slide === "creator" ? (
            <>
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-violet-200/85">
                Créateur :
              </span>{" "}
              <span className="font-semibold text-white">{creatorName}</span>
            </>
          ) : (
            <>
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-200/85">
                Quartier :
              </span>{" "}
              <span className="font-semibold text-white">{placeName}</span>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function DropMusic() {
  const started = useStore(gameStore).started;
  useEffect(() => {
    const unlock = () => unlockGameAudio();
    window.addEventListener("pointerdown", unlock, true);
    return () => window.removeEventListener("pointerdown", unlock, true);
  }, []);
  useEffect(() => {
    if (!started) return;
    startDropMusic();
    return () => stopDropMusic();
  }, [started]);
  return null;
}

export function GameUI() {
  return (
    <>
      <DropMusic />
      <StartScreen />
      <PauseIndicator />
      <ZoneTitle />
      <FlyIndicator />
      <ChestAndCredits />
      <DiamondBasket />
      <Pickaxe />
      <JumpButton />
      {/* Multitouch iOS · 2ᵉ doigt pendant joystick → micro/son/avatar/inventaire */}
      <RnHudTouchBridge />
    </>
  );
}
