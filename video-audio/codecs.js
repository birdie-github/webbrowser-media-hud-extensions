"use strict";

function createCodecState() {
  return {
    video: null,
    audio: null,
    rawVideo: null,
    rawAudio: null
  };
}

function formatCodecName(raw) {
  const clean = raw.trim();
  const lower = clean.toLowerCase();
  if (lower.startsWith("av01") || lower === "av1") return "AV1";
  if (lower.startsWith("vp09") || lower === "vp9") return "VP9";
  if (lower.startsWith("vp08") || lower === "vp8") return "VP8";
  if (lower.startsWith("avc1") || lower.startsWith("avc3")) return "H.264";
  if (lower.startsWith("hev1") || lower.startsWith("hvc1")) return "HEVC";
  if (lower.startsWith("dvh1") || lower.startsWith("dvhe")) return "Dolby Vision";
  if (lower.startsWith("vvc1") || lower.startsWith("vvi1")) return "VVC";
  if (lower.startsWith("theora")) return "Theora";
  if (lower === "mp4a.40.2") return "AAC-LC";
  if (lower === "mp4a.40.5" || lower === "mp4a.40.29") return "HE-AAC";
  if (lower.startsWith("mp4a.69") || lower.startsWith("mp4a.6b") || lower === "mp3") return "MP3";
  if (lower.startsWith("mp4a")) return "AAC";
  if (lower.startsWith("opus")) return "Opus";
  if (lower.startsWith("vorbis")) return "Vorbis";
  if (lower.startsWith("flac")) return "FLAC";
  if (lower.startsWith("alac")) return "ALAC";
  if (lower.startsWith("ec-3")) return "E-AC-3";
  if (lower.startsWith("ac-3")) return "AC-3";
  if (lower.startsWith("ac-4")) return "AC-4";
  return clean.split(".")[0].toUpperCase();
}

function parseMimeCodecs(mime) {
  const state = createCodecState();
  const codecMatch = mime.match(/(?:^|;)\s*codecs\s*=\s*["']?([^"';]+)["']?/i);
  if (!codecMatch) return state;

  const codecs = codecMatch[1].split(",").map(codec => codec.trim()).filter(Boolean);
  for (const codec of codecs) {
    if (/^(av01|av1|vp09|vp9|vp08|vp8|avc1|avc3|hev1|hvc1|dvh1|dvhe|vvc1|vvi1|theora)/i.test(codec)) {
      state.rawVideo = codec;
      state.video = formatCodecName(codec);
    } else if (/^(mp4a|mp3|opus|vorbis|flac|alac|ac-3|ec-3|ac-4)/i.test(codec)) {
      state.rawAudio = codec;
      state.audio = formatCodecName(codec);
    }
  }

  if (codecs.length === 1 && !state.video && !state.audio) {
    if (/^video\//i.test(mime)) {
      state.rawVideo = codecs[0];
      state.video = formatCodecName(codecs[0]);
    } else if (/^audio\//i.test(mime)) {
      state.rawAudio = codecs[0];
      state.audio = formatCodecName(codecs[0]);
    }
  }
  return state;
}

function parseYouTubeCodecsString(codecsStr) {
  if (typeof codecsStr !== "string") return null;
  const parts = codecsStr.split("/");
  const ytState = createCodecState();
  if (parts[0]) {
    const vRaw = parts[0].trim();
    ytState.rawVideo = vRaw;
    ytState.video = formatCodecName(vRaw);
  }
  if (parts[1]) {
    const aRaw = parts[1].trim();
    ytState.rawAudio = aRaw;
    ytState.audio = formatCodecName(aRaw);
  }
  return ytState;
}

function mergeBufferCodecs(state, codecsList) {
  if (!codecsList) return state;
  for (const [kind, rawKey] of [["video", "rawVideo"], ["audio", "rawAudio"]]) {
    if (state[kind]) continue;
    let candidate = null;
    for (const codec of codecsList) {
      if (!codec[rawKey]) continue;
      if (candidate && candidate[rawKey] !== codec[rawKey]) {
        candidate = null;
        break;
      }
      candidate = codec;
    }
    if (candidate) {
      state[kind] = candidate[kind];
      state[rawKey] = candidate[rawKey];
    }
  }
  return state;
}

function getContainerHint(mediaEl) {
  const src = mediaEl.currentSrc || mediaEl.src || "";
  if (!src || mediaEl.srcObject) return null;
  try {
    const url = new URL(src, window.location.href);
    if (url.protocol === "blob:") return null;
    const ext = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase();
    if (["mp4", "webm", "ogg", "mp3", "wav", "flac", "m4a", "aac", "opus", "mkv", "mov"].includes(ext)) {
      return `.${ext} (URL)`;
    }
  } catch (_) {}
  return null;
}
