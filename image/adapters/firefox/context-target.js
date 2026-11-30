"use strict";

function registerContextTargetAdapter({
  getLastCandidate,
  getLastPoint,
  isQualifyingImage,
  findQualifyingImageAtPoint,
  openExpandedHud
}) {
  // Resolve target image from both menus.getTargetElement(id) and elementsFromPoint overlay piercing
  function resolveContextTargetImage(targetElementId) {
    const candidate = getLastCandidate();
    if (candidate && isQualifyingImage(candidate)) {
      return candidate;
    }

    if (targetElementId !== null && targetElementId !== undefined && browser.menus && typeof browser.menus.getTargetElement === "function") {
      const rawTarget = browser.menus.getTargetElement(targetElementId);
      if (rawTarget) {
        if (isQualifyingImage(rawTarget)) {
          return rawTarget;
        }
        const nestedImg = rawTarget.querySelector && rawTarget.querySelector("img");
        if (nestedImg && isQualifyingImage(nestedImg)) {
          return nestedImg;
        }
        const rect = rawTarget.getBoundingClientRect && rawTarget.getBoundingClientRect();
        if (rect) {
          const point = getLastPoint();
          const cx = point.x || (rect.left + rect.width / 2);
          const cy = point.y || (rect.top + rect.height / 2);
          const pierced = findQualifyingImageAtPoint(cx, cy);
          if (pierced) return pierced;
        }
      }
    }

    return null;
  }

  hudWebExt.onMessage((message) => {
    if (!message || typeof message !== "object") return false;

    if (message.type === "CHECK_CONTEXT_TARGET") {
      const img = resolveContextTargetImage(message.targetElementId);
      return Promise.resolve({ qualifies: Boolean(img) });
    }

    if (message.type === "OPEN_HUD_FROM_CONTEXT") {
      const img = resolveContextTargetImage(message.targetElementId);
      if (img) {
        openExpandedHud(img);
      }
      return Promise.resolve({ opened: Boolean(img) });
    }

    return false;
  });
}
