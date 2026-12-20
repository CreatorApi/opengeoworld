"use client";

/**
 * Cibles tactiles dans l’iframe OGW · même positions que le HUD RN
 * (avatar, micro, écoute).
 *
 * Cause : sur iOS, dès qu’un doigt tient le joystick (WKWebView), le 2ᵉ doigt
 * est aussi livré au WebView — les Pressable RN au-dessus ne reçoivent rien.
 * Ces zones reprennent ce 2ᵉ doigt et postMessage → Expo.
 */
import { useEffect, useState } from "react";
import { useParentSafeArea } from "./touch-joystick";
import { isTouchScreen } from "./jump-button";

function postToRn(type: string, extra?: Record<string, unknown>) {
  try {
    window.parent?.postMessage({ type, ...extra }, "*");
  } catch {
    /* hors iframe */
  }
}

/** Hits inventaire (close / bag / equip) publiés par city quand le panneau est ouvert. */
type SheetHit = {
  id: string;
  kind: "close" | "bag" | "equip";
  index?: number;
  slot?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

type SheetBox = {
  top: number;
  right: number;
  width: number;
};

function HudHit({
  label,
  style,
  onTap,
}: {
  label: string;
  style: React.CSSProperties;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
      data-hud-control="1"
      aria-label={label}
      className="pointer-events-auto fixed z-50 rounded-full"
      style={{
        ...style,
        touchAction: "none",
        background: "transparent",
        border: "0",
        padding: 0,
        margin: 0,
        WebkitTapHighlightColor: "transparent",
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        onTap();
      }}
      onPointerUp={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
    />
  );
}

export function RnHudTouchBridge() {
  const safe = useParentSafeArea();
  const [enabled, setEnabled] = useState(false);
  const [sheetBox, setSheetBox] = useState<SheetBox | null>(null);
  const [sheetHits, setSheetHits] = useState<SheetHit[]>([]);

  useEffect(() => {
    const update = () => setEnabled(isTouchScreen());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // Uniquement équip / déséquip · écoute trosor:characterSheet (hits bag/equip).
  // Ne touche pas FAB / micro / son.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type !== "trosor:characterSheet") return;
      if (!data.open) {
        setSheetBox(null);
        setSheetHits([]);
        return;
      }
      const top = Number(data.top);
      const right = Number(data.right);
      const width = Number(data.width);
      if (![top, right, width].every((n) => Number.isFinite(n) && n >= 0)) {
        setSheetBox(null);
        setSheetHits([]);
        return;
      }
      setSheetBox({ top, right, width });
      const rawHits = Array.isArray(data.hits) ? data.hits : [];
      const next: SheetHit[] = [];
      for (const hit of rawHits) {
        if (!hit || typeof hit !== "object") continue;
        const x = Number(hit.x);
        const y = Number(hit.y);
        const w = Number(hit.w);
        const h = Number(hit.h);
        if (![x, y, w, h].every((n) => Number.isFinite(n)) || w <= 0 || h <= 0) {
          continue;
        }
        if (hit.kind === "close") {
          next.push({ id: String(hit.id ?? "close"), kind: "close", x, y, w, h });
        } else if (hit.kind === "bag" && Number.isFinite(Number(hit.index))) {
          next.push({
            id: String(hit.id ?? `bag:${hit.index}`),
            kind: "bag",
            index: Number(hit.index),
            x,
            y,
            w,
            h,
          });
        } else if (hit.kind === "equip" && typeof hit.slot === "string") {
          next.push({
            id: String(hit.id ?? `equip:${hit.slot}`),
            kind: "equip",
            slot: hit.slot,
            x,
            y,
            w,
            h,
          });
        }
      }
      setSheetHits(next);
    };
    window.addEventListener("message", onMessage);
    postToRn("trosor:characterSheetQuery");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!enabled) return null;

  // Aligné CharacterAvatarFab · hors Frapper (Frapper bottom≈142, FAB≈202).
  const fabBottom = Math.max(180, Math.min(safe.bottom, 40) + 168);
  const fabRight = Math.max(16, Math.min(safe.right, 24) + 12);
  const fabSize = 52;

  // Micro à gauche · son près du FAB · même bande que le FAB (pas sous Frapper).
  const voiceSize = 44;
  const voiceGap = 10;
  const voiceBottom = fabBottom + Math.round((fabSize - voiceSize) / 2);
  const voiceRightListen = fabRight + fabSize + voiceGap;
  const voiceRightMic = voiceRightListen + voiceSize + voiceGap;
  // Hit légèrement plus large que le visuel 44 · doigt 2 pendant joystick.
  const voiceHit = 52;
  const voiceHitPad = (voiceHit - voiceSize) / 2;

  return (
    <div className="pointer-events-none fixed inset-0 z-50" aria-hidden={false}>
      {/* Inventaire d’abord · FAB/micro/son après (z plus haut) pour ne pas les masquer. */}
      {sheetBox
        ? sheetHits.map((hit) => (
            <HudHit
              key={hit.id}
              label={
                hit.kind === "close"
                  ? "Fermer inventaire"
                  : hit.kind === "bag"
                    ? `Case sac ${(hit.index ?? 0) + 1}`
                    : `Emplacement ${hit.slot ?? ""}`
              }
              style={{
                width: hit.w,
                height: hit.h,
                top: sheetBox.top + hit.y,
                right: sheetBox.right + (sheetBox.width - hit.x - hit.w),
                borderRadius: 6,
                // Même plan que FAB/micro · au-dessus du canvas pendant le joystick.
                zIndex: 70,
              }}
              onTap={() => {
                if (hit.kind === "close") {
                  // Même action que le bonhomme FAB (toggle) · chemin déjà fiable.
                  postToRn("trosor:openCharacter");
                  return;
                }
                if (hit.kind === "bag") {
                  postToRn("trosor:characterSheetAction", {
                    kind: "bag",
                    index: hit.index,
                  });
                  return;
                }
                postToRn("trosor:characterSheetAction", {
                  kind: "equip",
                  slot: hit.slot,
                });
              }}
            />
          ))
        : null}
      <HudHit
        label="Ouvrir fiche personnage"
        style={{
          width: fabSize,
          height: fabSize,
          right: fabRight,
          bottom: fabBottom,
          zIndex: 70,
        }}
        onTap={() => postToRn("trosor:openCharacter")}
      />
      <HudHit
        label="Écoute vocale proximité"
        style={{
          width: voiceHit,
          height: voiceHit,
          right: voiceRightListen - voiceHitPad,
          bottom: voiceBottom - voiceHitPad,
          zIndex: 70,
        }}
        onTap={() => postToRn("trosor:toggleVoiceListen")}
      />
      <HudHit
        label="Micro proximité"
        style={{
          width: voiceHit,
          height: voiceHit,
          right: voiceRightMic - voiceHitPad,
          bottom: voiceBottom - voiceHitPad,
          zIndex: 70,
        }}
        onTap={() => postToRn("trosor:toggleVoiceMic")}
      />
    </div>
  );
}
