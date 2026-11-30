"use strict";

function createHudCodecBridge({ onMediaObserved, dbg, dbgWarn }) {
  const mediaSourceBuffers = new WeakMap(); // MediaSource -> Map<SourceBuffer, CodecState>
  const bufferOwners = new WeakMap();       // SourceBuffer -> Map<SourceBuffer, CodecState>
  const blobUrlBuffers = new Map();         // blob URL -> Map<SourceBuffer, CodecState>

  function buffersForMediaSource(source) {
    let buffers = mediaSourceBuffers.get(source);
    if (!buffers) {
      buffers = new Map();
      mediaSourceBuffers.set(source, buffers);
    }
    return buffers;
  }

  // Universal, Xray-Safe & CSP/TrustedTypes-Immune Hooks via exportFunction
  try {
    const pageWin = window.wrappedJSObject;

    if (pageWin && pageWin.MediaSource && pageWin.MediaSource.prototype) {
      const msProto = pageWin.MediaSource.prototype;
      const origAdd = msProto.addSourceBuffer;

      if (typeof origAdd === "function") {
        const wrappedAdd = function (mimeType) {
          const sb = Function.prototype.apply.call(origAdd, this, arguments);
          try {
            const buffers = buffersForMediaSource(this);
            buffers.set(sb, parseMimeCodecs(typeof mimeType === "string" ? mimeType : ""));
            bufferOwners.set(sb, buffers);
          } catch (err) {
            dbgWarn("addSourceBuffer hook error:", err);
          }
          return sb;
        };
        exportFunction(wrappedAdd, msProto, { defineAs: "addSourceBuffer" });
        dbg("Hooked MediaSource.prototype.addSourceBuffer");
      }

      const origRemove = msProto.removeSourceBuffer;
      if (typeof origRemove === "function") {
        exportFunction(function (buffer) {
          const result = Function.prototype.apply.call(origRemove, this, arguments);
          bufferOwners.get(buffer)?.delete(buffer);
          bufferOwners.delete(buffer);
          return result;
        }, msProto, { defineAs: "removeSourceBuffer" });
      }

      if (pageWin.SourceBuffer && pageWin.SourceBuffer.prototype) {
        const sbProto = pageWin.SourceBuffer.prototype;
        const origChange = sbProto.changeType;
        if (typeof origChange === "function") {
          const wrappedChange = function (mimeType) {
            const result = Function.prototype.apply.call(origChange, this, arguments);
            try {
              bufferOwners.get(this)?.set(this, parseMimeCodecs(typeof mimeType === "string" ? mimeType : ""));
            } catch (err) {
              dbgWarn("changeType hook error:", err);
            }
            return result;
          };
          exportFunction(wrappedChange, sbProto, { defineAs: "changeType" });
          dbg("Hooked SourceBuffer.prototype.changeType");
        }
      }
    } else {
      dbgWarn("pageWin.MediaSource unavailable in this frame/compartment");
    }

    // Bind MediaSource instances to their blob: URLs
    if (pageWin && pageWin.URL && typeof pageWin.URL.createObjectURL === "function") {
      const origCreateObjURL = pageWin.URL.createObjectURL;

      const wrappedCreateObjURL = function (obj) {
        const url = Function.prototype.apply.call(origCreateObjURL, this, arguments);
        try {
          if (url && pageWin.MediaSource && obj instanceof pageWin.MediaSource) {
            if (blobUrlBuffers.size >= 100) {
              const oldestKey = blobUrlBuffers.keys().next().value;
              blobUrlBuffers.delete(oldestKey);
            }
            // Keep associations after revocation for players already using the URL.
            blobUrlBuffers.set(url, buffersForMediaSource(obj));
          }
        } catch (err) {
          dbgWarn("createObjectURL hook error:", err);
        }
        return url;
      };
      exportFunction(wrappedCreateObjURL, pageWin.URL, { defineAs: "createObjectURL" });
      dbg("Hooked URL.createObjectURL");
    }

    // Hook HTMLMediaElement.prototype.play & load to catch detached media elements
    if (pageWin && pageWin.HTMLMediaElement && pageWin.HTMLMediaElement.prototype) {
      const mediaProto = pageWin.HTMLMediaElement.prototype;
      for (const method of ["play", "load"]) {
        const origMethod = mediaProto[method];
        if (typeof origMethod === "function") {
          const wrappedMethod = function () {
            try {
              onMediaObserved(this);
              dbg(`Captured media element via HTMLMediaElement.prototype.${method}()`);
            } catch (_) {}
            return Function.prototype.apply.call(origMethod, this, arguments);
          };
          exportFunction(wrappedMethod, mediaProto, { defineAs: method });
        }
      }
    }
  } catch (err) {
    dbgWarn("Failed installing Xray hooks:", err);
  }

  function getYouTubePlayerCodecs(mediaEl) {
    try {
      const player = document.getElementById("movie_player");
      if (!player || !player.contains(mediaEl)) return null;
      const rawPlayer = player.wrappedJSObject || player;
      if (rawPlayer && typeof rawPlayer.getStatsForNerds === "function") {
        const stats = rawPlayer.getStatsForNerds();
        return parseYouTubeCodecsString(stats?.codecs);
      }
    } catch (_) {}
    return null;
  }

  function resolveCodecs(mediaEl) {
    const state = getYouTubePlayerCodecs(mediaEl) || createCodecState();
    const buffers = mediaEl.srcObject
      ? mediaSourceBuffers.get(mediaEl.srcObject)
      : blobUrlBuffers.get(mediaEl.currentSrc);
    return mergeBufferCodecs(state, buffers?.values());
  }

  return { resolveCodecs };
}
