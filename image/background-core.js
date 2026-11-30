"use strict";

const DEFAULT_SETTINGS = imageActivationDefaults;
const MENU_ID = "show-image-info-hud";
const MAX_CACHE_ENTRIES = 2000;
const headerCache = new Map();

function setCacheEntry(url, data) {
  if (!url || url.startsWith("data:")) return;
  if (headerCache.has(url)) {
    headerCache.delete(url);
  } else if (headerCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = headerCache.keys().next().value;
    headerCache.delete(oldestKey);
  }
  headerCache.set(url, data);
}

function getCacheEntry(url) {
  if (!url || !headerCache.has(url)) return null;
  const val = headerCache.get(url);
  headerCache.delete(url);
  headerCache.set(url, val);
  return val;
}

function recordResponseHeaders(details) {
  if (details.statusCode !== 200) return;
  const headers = details.responseHeaders || [];
  let contentType = null;
  let contentLength = null;

  for (const h of headers) {
    const name = h.name.toLowerCase();
    if (name === "content-type" && h.value) {
      contentType = h.value.split(";")[0].trim().toLowerCase();
    } else if (name === "content-length" && h.value) {
      const parsed = parseInt(h.value, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        contentLength = parsed;
      }
    }
  }

  if (contentType || contentLength !== null) {
    const existing = getCacheEntry(details.url) || {};
    setCacheEntry(details.url, {
      contentType: contentType || existing.contentType || null,
      contentLength: contentLength !== null ? contentLength : (existing.contentLength ?? null),
      timestamp: Date.now()
    });
  }
}

function handleImageMetadataRequest(message) {
  if (!message || message.type !== "GET_IMAGE_METADATA") return false;
  const { url, needBytes } = message;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;

  if (!needBytes) return Promise.resolve(getCacheEntry(url));
  return fetchImagePrefix(url, "omit", 3500).then(probe => {
    if (probe?.headerBytes) probe.headerBytes = Array.from(probe.headerBytes);
    return probe;
  });
}
