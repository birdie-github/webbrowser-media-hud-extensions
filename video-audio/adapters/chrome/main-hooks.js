(() => {
  "use strict";

  const mediaSourceMimes = new WeakMap(); // MediaSource -> Map<SourceBuffer, string>
  const bufferOwners = new WeakMap();     // SourceBuffer -> MediaSource
  const mediaSourceUrls = new WeakMap();  // MediaSource -> Set<string>
  const instrumentedMedia = new WeakSet();

  function mimesForMediaSource(source) {
    let mimes = mediaSourceMimes.get(source);
    if (!mimes) {
      mimes = new Map();
      mediaSourceMimes.set(source, mimes);
    }
    return mimes;
  }

  function publishBlobCodecs(source) {
    const urls = mediaSourceUrls.get(source);
    if (!urls || !urls.size) return;
    const mimes = Array.from(mimesForMediaSource(source).values());
    for (const url of urls) {
      window.postMessage({ __codecHudMsg: "blob", url, mimes }, "*");
    }
  }

  function writeElementMseAttribute(el) {
    if (!el || !el.srcObject) return;
    const mimes = mediaSourceMimes.get(el.srcObject);
    if (!mimes) return;
    el.setAttribute("data-__codec-hud-mse", JSON.stringify(Array.from(mimes.values())));
  }

  function ensureMediaListener(el) {
    if (!el || instrumentedMedia.has(el)) return;
    instrumentedMedia.add(el);
    el.addEventListener("__codecHudQueryMse", () => writeElementMseAttribute(el));
  }

  if (typeof MediaSource === "function" && MediaSource.prototype) {
    const msProto = MediaSource.prototype;
    const origAdd = msProto.addSourceBuffer;
    if (typeof origAdd === "function") {
      msProto.addSourceBuffer = function (mimeType) {
        const sb = origAdd.apply(this, arguments);
        try {
          mimesForMediaSource(this).set(sb, typeof mimeType === "string" ? mimeType : "");
          bufferOwners.set(sb, this);
          publishBlobCodecs(this);
        } catch (_) {}
        return sb;
      };
    }

    const origRemove = msProto.removeSourceBuffer;
    if (typeof origRemove === "function") {
      msProto.removeSourceBuffer = function (buffer) {
        const result = origRemove.apply(this, arguments);
        const owner = bufferOwners.get(buffer);
        if (owner) {
          mediaSourceMimes.get(owner)?.delete(buffer);
          bufferOwners.delete(buffer);
          publishBlobCodecs(owner);
        }
        return result;
      };
    }

    if (typeof SourceBuffer === "function" && SourceBuffer.prototype) {
      const sbProto = SourceBuffer.prototype;
      const origChange = sbProto.changeType;
      if (typeof origChange === "function") {
        sbProto.changeType = function (mimeType) {
          const result = origChange.apply(this, arguments);
          try {
            const owner = bufferOwners.get(this);
            if (owner) {
              mimesForMediaSource(owner).set(this, typeof mimeType === "string" ? mimeType : "");
              publishBlobCodecs(owner);
            }
          } catch (_) {}
          return result;
        };
      }
    }
  }

  if (URL && typeof URL.createObjectURL === "function") {
    const origCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = function (obj) {
      const url = origCreateObjectURL.apply(this, arguments);
      try {
        if (url && typeof MediaSource === "function" && obj instanceof MediaSource) {
          let urls = mediaSourceUrls.get(obj);
          if (!urls) {
            urls = new Set();
            mediaSourceUrls.set(obj, urls);
          }
          urls.add(url);
          publishBlobCodecs(obj);
        }
      } catch (_) {}
      return url;
    };
  }

  if (typeof HTMLMediaElement === "function" && HTMLMediaElement.prototype) {
    const mediaProto = HTMLMediaElement.prototype;
    const srcObjectDesc = Object.getOwnPropertyDescriptor(mediaProto, "srcObject");
    if (srcObjectDesc && typeof srcObjectDesc.set === "function") {
      Object.defineProperty(mediaProto, "srcObject", {
        configurable: srcObjectDesc.configurable,
        enumerable: srcObjectDesc.enumerable,
        get: srcObjectDesc.get,
        set(value) {
          try {
            ensureMediaListener(this);
          } catch (_) {}
          return srcObjectDesc.set.call(this, value);
        }
      });
    }

    for (const method of ["play", "load"]) {
      const origMethod = mediaProto[method];
      if (typeof origMethod === "function") {
        mediaProto[method] = function () {
          try {
            ensureMediaListener(this);
            this.dispatchEvent(new Event("__codecHudMediaHook", { bubbles: true, composed: true }));
          } catch (_) {}
          return origMethod.apply(this, arguments);
        };
      }
    }
  }

  document.addEventListener("__codecHudQueryMse", (event) => {
    const target = event.target;
    if (target && (target.tagName === "VIDEO" || target.tagName === "AUDIO")) {
      ensureMediaListener(target);
      writeElementMseAttribute(target);
    }
  }, true);

  document.addEventListener("__codecHudQueryYt", (event) => {
    try {
      const player = event.target;
      if (player && typeof player.getStatsForNerds === "function") {
        const stats = player.getStatsForNerds();
        if (stats && typeof stats.codecs === "string") {
          player.setAttribute("data-__codec-hud-yt", stats.codecs);
        }
      }
    } catch (_) {}
  }, true);
})();
