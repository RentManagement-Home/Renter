import { showToast } from "./utils.js";
import {
  isStandaloneDisplayMode,
  isIOSUserAgent,
  shouldHideInstallUI,
  resolveInstallAction,
} from "./pwa-helpers.js";

/* ======================================================================
 * PWA RUNTIME STATE (CAPTURED IMMEDIATELY ON SCRIPT LOAD)
 * ==================================================================== */
export const pwaState = {
  deferredPrompt: null,
  isStandalone: isStandaloneDisplayMode(),
  isInstalled: isStandaloneDisplayMode(),
  isIOS: isIOSUserAgent(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
    typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0
  ),
  iosGuideOpen: false,
  installing: false,
  icon192Url: "./icons/icon-192.png",
  icon512Url: "./icons/icon-512.png",
  iconMaskable512Url: "./icons/icon-maskable-512.png",
  appleTouchIconUrl: "./icons/apple-touch-icon.png",
  manifestBlobUrl: "",
  swRegistered: false,
};

let onPwaUpdateCallback = () => {};
let pwaInitialized = false;
let swReloading = false;

function notifyPwaUpdate() {
  try {
    onPwaUpdateCallback();
  } catch (_) {}
}

// Hydrate any beforeinstallprompt / appinstalled captured by the inline <head>
// script before ES modules (and remote Firebase imports) finished loading.
if (typeof window !== "undefined") {
  if (window.__khDeferredPrompt) {
    pwaState.deferredPrompt = window.__khDeferredPrompt;
  }
  if (window.__khAppInstalled) {
    pwaState.isInstalled = true;
    pwaState.deferredPrompt = null;
  }

  const syncPromptFromWindow = () => {
    if (window.__khDeferredPrompt) {
      pwaState.deferredPrompt = window.__khDeferredPrompt;
      notifyPwaUpdate();
    }
  };

  const handleInstalled = () => {
    pwaState.isInstalled = true;
    pwaState.deferredPrompt = null;
    window.__khDeferredPrompt = null;
    window.__khAppInstalled = true;
    pwaState.iosGuideOpen = false;
    pwaState.installing = false;
    notifyPwaUpdate();
    showToast("KirayaHub has been added to your home screen.", "success", {
      title: "App Installed",
    });
  };

  window.addEventListener("kh:install-prompt-ready", syncPromptFromWindow);
  window.addEventListener("kh:app-installed", handleInstalled);

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    window.__khDeferredPrompt = event;
    pwaState.deferredPrompt = event;
    notifyPwaUpdate();
  });

  window.addEventListener("appinstalled", handleInstalled);

  try {
    const standaloneMedia = window.matchMedia("(display-mode: standalone)");
    const handleDisplayModeChange = (ev) => {
      if (ev.matches || isStandaloneDisplayMode()) {
        pwaState.isStandalone = true;
        pwaState.isInstalled = true;
        pwaState.deferredPrompt = null;
        pwaState.iosGuideOpen = false;
        notifyPwaUpdate();
      }
    };
    if (standaloneMedia?.addEventListener) {
      standaloneMedia.addEventListener("change", handleDisplayModeChange);
    } else if (standaloneMedia?.addListener) {
      standaloneMedia.addListener(handleDisplayModeChange);
    }
  } catch (_) {}
}

/* ======================================================================
 * HTML5 CANVAS PNG ICON GENERATOR (192x192, 512x512, MASKABLE, APPLE)
 * ==================================================================== */
function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Generates a crisp PNG Data URL on an HTML5 <canvas>:
 * Clean blue rounded square with a white house/building icon and "KH" text.
 */
export function generateCanvasAppIcon(size, { maskable = false } = {}) {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  ctx.clearRect(0, 0, size, size);

  // 1. Background: clean blue diagonal gradient (full bleed if maskable, rounded square otherwise)
  ctx.save();
  if (maskable) {
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
  } else {
    drawRoundedRectPath(ctx, 0, 0, size, size, size * 0.22);
  }
  ctx.clip();

  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, "#2563EB");
  grad.addColorStop(0.55, "#1D4ED8");
  grad.addColorStop(1, "#1E40AF");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle ambient top highlight
  const glow = ctx.createRadialGradient(
    size * 0.28,
    size * 0.16,
    size * 0.02,
    size * 0.28,
    size * 0.16,
    size * 0.72
  );
  glow.addColorStop(0, "rgba(147, 197, 253, 0.34)");
  glow.addColorStop(1, "rgba(37, 99, 235, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  // Subtle inner rim for crisp definition on light/dark wallpapers
  if (!maskable) {
    drawRoundedRectPath(
      ctx,
      size * 0.025,
      size * 0.025,
      size * 0.95,
      size * 0.95,
      size * 0.2
    );
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = Math.max(2, size * 0.015);
    ctx.stroke();
  }

  // 2. Foreground artwork (scaled inside 76% safe zone for maskable icons)
  const scale = maskable ? 0.76 : 0.92;
  ctx.translate(size / 2, size / 2);
  ctx.scale(scale, scale);
  ctx.translate(-size / 2, -size / 2);

  // White House / Building Emblem (upper half)
  const cx = size * 0.5;
  const roofApexY = size * 0.155;
  const roofEaveY = size * 0.365;
  const roofHalfW = size * 0.285;
  const houseHalfW = size * 0.21;
  const houseTopY = size * 0.345;
  const houseBotY = size * 0.575;

  // Chimney
  ctx.fillStyle = "#FFFFFF";
  drawRoundedRectPath(
    ctx,
    cx + size * 0.105,
    size * 0.205,
    size * 0.06,
    size * 0.12,
    size * 0.014
  );
  ctx.fill();

  // Building Body
  drawRoundedRectPath(
    ctx,
    cx - houseHalfW,
    houseTopY,
    houseHalfW * 2,
    houseBotY - houseTopY,
    size * 0.028
  );
  ctx.fill();

  // Pitched Roof Stroke
  ctx.beginPath();
  ctx.moveTo(cx - roofHalfW, roofEaveY);
  ctx.lineTo(cx, roofApexY);
  ctx.lineTo(cx + roofHalfW, roofEaveY);
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = size * 0.056;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();

  // Door & Windows carved in deep blue inside building body
  ctx.fillStyle = "#1D4ED8";
  const doorW = size * 0.095;
  const doorH = size * 0.135;
  drawRoundedRectPath(
    ctx,
    cx - doorW / 2,
    houseBotY - doorH + size * 0.008,
    doorW,
    doorH,
    size * 0.022
  );
  ctx.fill();

  // Left & right apartment windows
  const winSize = size * 0.058;
  drawRoundedRectPath(
    ctx,
    cx - houseHalfW + size * 0.045,
    houseTopY + size * 0.055,
    winSize,
    winSize,
    size * 0.012
  );
  ctx.fill();
  drawRoundedRectPath(
    ctx,
    cx + houseHalfW - size * 0.045 - winSize,
    houseTopY + size * 0.055,
    winSize,
    winSize,
    size * 0.012
  );
  ctx.fill();

  // 3. Bold Crisp "KH" Monogram (lower half)
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `800 ${Math.round(size * 0.245)}px "Bricolage Grotesque", "DM Sans", ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("KH", cx, size * 0.765);

  ctx.restore();
  return canvas.toDataURL("image/png");
}

/* ======================================================================
 * DYNAMIC MANIFEST BLOB URL & FAVICON/APPLE-TOUCH-ICON INJECTION
 * ==================================================================== */
export function injectDynamicManifestAndIcons() {
  if (typeof document === "undefined" || typeof window === "undefined") return;

  try {
    // Generate crisp HTML5 Canvas PNG data URLs for in-app UI previews (e.g. iOS modal)
    // while keeping <link rel="manifest" href="./manifest.json"> pointing to the real
    // HTTP/HTTPS manifest.json & static ./icons/*.png files required by Chrome/Android
    // WebAPK installability checks (Chrome rejects blob: manifest URLs for installation).
    const icon192 = generateCanvasAppIcon(192, { maskable: false });
    const icon512 = generateCanvasAppIcon(512, { maskable: false });
    const iconMaskable512 = generateCanvasAppIcon(512, { maskable: true });
    const apple180 = generateCanvasAppIcon(180, { maskable: true });

    if (icon192) pwaState.icon192Url = icon192;
    if (icon512) pwaState.icon512Url = icon512;
    if (iconMaskable512) pwaState.iconMaskable512Url = iconMaskable512;
    if (apple180) pwaState.appleTouchIconUrl = apple180;

    // Ensure static manifest link exists (never replace valid ./manifest.json with blob:)
    let manifestLink =
      document.getElementById("kh-pwa-manifest") ||
      document.querySelector('link[rel="manifest"]');
    if (!manifestLink) {
      manifestLink = document.createElement("link");
      manifestLink.rel = "manifest";
      manifestLink.id = "kh-pwa-manifest";
      manifestLink.href = "./manifest.json";
      document.head.appendChild(manifestLink);
    }
  } catch (_) {}
}

/* ======================================================================
 * NETWORK-FIRST SERVICE WORKER REGISTRATION & AUTOMATIC UPDATES
 * ==================================================================== */
export async function registerPwaServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;

  try {
    const hadController = Boolean(navigator.serviceWorker.controller);

    // Reload automatically when a newly deployed service worker takes control
    // of an already-open installed app, so future updates appear automatically.
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || swReloading) return;
      swReloading = true;
      window.location.reload();
    });

    const registration = await navigator.serviceWorker.register("./service-worker.js", {
      scope: "./",
      updateViaCache: "none",
    });
    pwaState.swRegistered = true;

    // Immediately trigger waiting worker if any
    if (registration.waiting) {
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
    }
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          installing.postMessage({ type: "SKIP_WAITING" });
        }
      });
    });

    // Check for latest site version immediately and whenever returning to the app
    registration.update().catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        registration.update().catch(() => {});
      }
    });

    return registration;
  } catch (_) {
    return null;
  }
}

/* ======================================================================
 * PUBLIC API FOR APP VIEWS & INSTALL BUTTON
 * ==================================================================== */
export function initPwa({ onUpdate } = {}) {
  if (typeof onUpdate === "function") {
    onPwaUpdateCallback = onUpdate;
  }
  if (pwaInitialized) return;
  pwaInitialized = true;

  pwaState.isStandalone = isStandaloneDisplayMode();
  if (pwaState.isStandalone) {
    pwaState.isInstalled = true;
  }

  injectDynamicManifestAndIcons();
  void registerPwaServiceWorker();
}

export function shouldHidePwaInstall() {
  if (isStandaloneDisplayMode()) {
    pwaState.isStandalone = true;
    pwaState.isInstalled = true;
  }
  return shouldHideInstallUI({
    isStandalone: pwaState.isStandalone,
    isInstalled: pwaState.isInstalled,
  });
}

export function getPwaInstallAction() {
  if (typeof window !== "undefined" && window.__khDeferredPrompt && !pwaState.deferredPrompt) {
    pwaState.deferredPrompt = window.__khDeferredPrompt;
  }
  return resolveInstallAction({
    hasDeferredPrompt: Boolean(pwaState.deferredPrompt),
    isStandalone: pwaState.isStandalone,
    isInstalled: pwaState.isInstalled,
    isIOS: pwaState.isIOS,
  });
}

export function closeIosInstallGuide() {
  pwaState.iosGuideOpen = false;
}

export async function triggerPwaInstall() {
  if (typeof window !== "undefined" && window.__khDeferredPrompt && !pwaState.deferredPrompt) {
    pwaState.deferredPrompt = window.__khDeferredPrompt;
  }
  const action = getPwaInstallAction();

  if (action === "hidden") {
    notifyPwaUpdate();
    showToast("KirayaHub is already installed on this device and updates automatically.", "success", {
      title: "App Installed",
    });
    return { status: "hidden" };
  }

  // Direct Native Auto-Install on Android Chrome / Chromium (NO 3-step manual popup).
  // CRITICAL: Call promptEvent.prompt() SYNCHRONOUSLY before any DOM re-render so
  // the browser preserves transient user activation.
  if (action === "native-prompt" && pwaState.deferredPrompt) {
    const promptEvent = pwaState.deferredPrompt;
    try {
      const promptPromise = promptEvent.prompt();
      pwaState.installing = true;
      notifyPwaUpdate();

      await promptPromise;
      const choice = await promptEvent.userChoice;
      pwaState.deferredPrompt = null;
      if (typeof window !== "undefined") {
        window.__khDeferredPrompt = null;
      }
      pwaState.installing = false;
      if (choice?.outcome === "accepted") {
        pwaState.isInstalled = true;
        notifyPwaUpdate();
        return { status: "accepted" };
      }
      notifyPwaUpdate();
      return { status: "dismissed" };
    } catch (_) {
      pwaState.installing = false;
      pwaState.deferredPrompt = null;
      if (typeof window !== "undefined") {
        window.__khDeferredPrompt = null;
      }
      notifyPwaUpdate();
      return { status: "error" };
    }
  }

  // iOS Safari (WebKit does not support beforeinstallprompt)
  if (action === "ios-guide") {
    pwaState.iosGuideOpen = true;
    notifyPwaUpdate();
    return { status: "ios-guide" };
  }

  // Check if running inside an embedded preview iframe (browsers block beforeinstallprompt in iframes)
  let inIframe = false;
  try {
    inIframe = typeof window !== "undefined" && window.self !== window.top;
  } catch (_) {
    inIframe = true;
  }

  if (inIframe) {
    showToast(
      "Open KirayaHub directly in a full Chrome tab (outside the preview frame) to install the app.",
      "info",
      { title: "Open in Browser to Install" }
    );
    return { status: "iframe-blocked" };
  }

  // Fallback when browser hasn't provided beforeinstallprompt (e.g. recently dismissed or non-Chromium)
  showToast(
    "Tap your browser menu (⋮) and choose 'Install app' or 'Add to Home screen'.",
    "info",
    { title: "Install KirayaHub" }
  );
  return { status: "unavailable" };
}
