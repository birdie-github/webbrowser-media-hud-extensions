"use strict";

function createHudCodecBridge({ onMediaObserved, onCodecsUpdated }) {
  const blobUrlMimes = new Map(); // blob URL -> string[]

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.__codecHudMsg !== "blob") return;
    const { url, mimes } = event.data;
    if (typeof url !== "string" || !Array.isArray(mimes)) return;
    if (blobUrlMimes.has(url)) {
      blobUrlMimes.delete(url);
    } else if (blobUrlMimes.size >= 100) {
      const oldestKey = blobUrlMimes.keys().next().value;
      blobUrlMimes.delete(oldestKey);
    }
    blobUrlMimes.set(url, mimes);
    if (onCodecsUpdated) onCodecsUpdated();
  });

  window.addEventListener("__codecHudMediaHook", (event) => {
    const el = event.composedPath().find(node => node.tagName === "VIDEO" || node.tagName === "AUDIO");
    if (el) onMediaObserved(el);
  }, true);

  function getYouTubePlayerCodecs(mediaEl) {
    try {
      const player = document.getElementById("movie_player");
      if (!player || !player.contains(mediaEl)) return null;
      player.dispatchEvent(new Event("__codecHudQueryYt"));
      const raw = player.getAttribute("data-__codec-hud-yt");
      player.removeAttribute("data-__codec-hud-yt");
      return parseYouTubeCodecsString(raw);
    } catch (_) {}
    return null;
  }

  function getElementMseMimes(mediaEl) {
    try {
      mediaEl.dispatchEvent(new Event("__codecHudQueryMse"));
      const raw = mediaEl.getAttribute("data-__codec-hud-mse");
      mediaEl.removeAttribute("data-__codec-hud-mse");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return null;
  }

  function resolveCodecs(mediaEl) {
    const state = getYouTubePlayerCodecs(mediaEl) || createCodecState();
    const mimes = blobUrlMimes.get(mediaEl.currentSrc) || getElementMseMimes(mediaEl);
    if (!mimes || !mimes.length) return state;
    return mergeBufferCodecs(state, mimes.map(parseMimeCodecs));
  }

  return { resolveCodecs };
}
