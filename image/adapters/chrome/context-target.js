"use strict";

function registerContextTargetAdapter({
  getLastCandidate,
  getLastPoint,
  isQualifyingImage,
  findQualifyingImageAtPoint,
  openExpandedHud
}) {
  function resolveContextTargetImage() {
    const candidate = getLastCandidate();
    if (candidate && isQualifyingImage(candidate)) {
      return candidate;
    }
    const point = getLastPoint();
    if (point && point.time && Date.now() - point.time < 30000) {
      return findQualifyingImageAtPoint(point.x, point.y);
    }
    return null;
  }

  hudWebExt.onMessage((message) => {
    if (!message || typeof message !== "object") return false;

    if (message.type === "OPEN_HUD_FROM_CONTEXT") {
      const img = resolveContextTargetImage();
      if (img) {
        openExpandedHud(img);
      }
      return Promise.resolve({ opened: Boolean(img) });
    }

    return false;
  });
}
