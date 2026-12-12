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

function postToRn(type: string) {
  try {
    window.parent?.postMessage({ type }, "*");
  } catch {
    /* hors iframe */
  }
}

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

  useEffect(() => {
    const update = () => setEnabled(isTouchScreen());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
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

  return (
    <div className="pointer-events-none fixed inset-0 z-50" aria-hidden={false}>
      <HudHit
        label="Ouvrir fiche personnage"
        style={{
          width: fabSize,
          height: fabSize,
          right: fabRight,
          bottom: fabBottom,
        }}
        onTap={() => postToRn("trosor:openCharacter")}
      />
      <HudHit
        label="Écoute vocale proximité"
        style={{
          width: voiceSize,
          height: voiceSize,
          right: voiceRightListen,
          bottom: voiceBottom,
        }}
        onTap={() => postToRn("trosor:toggleVoiceListen")}
      />
      <HudHit
        label="Micro proximité"
        style={{
          width: voiceSize,
          height: voiceSize,
          right: voiceRightMic,
          bottom: voiceBottom,
        }}
        onTap={() => postToRn("trosor:toggleVoiceMic")}
      />
    </div>
  );
}
