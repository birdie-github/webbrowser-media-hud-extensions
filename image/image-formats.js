"use strict";

function computeAspectRatio(w, h) {
  if (!w || !h) return "";
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(w, h);
  const rw = w / divisor;
  const rh = h / divisor;

  if (rw <= 64 && rh <= 64) {
    return `${rw}:${rh}`;
  }

  const ratio = w / h;
  const commonRatios = [
    [16, 9],
    [4, 3],
    [3, 2],
    [21, 9],
    [1, 1],
    [9, 16],
    [3, 4],
    [2, 3],
    [5, 4]
  ];
  for (const [cw, ch] of commonRatios) {
    if (Math.abs(ratio - cw / ch) < 0.015) {
      return `~${cw}:${ch}`;
    }
  }
  return `${ratio.toFixed(2)}:1`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

// Magic Byte Container & Bit-Depth / Subsampling / Animation Analyzer
function analyzeHeaderBytes(bytes, mimeHint, urlHint) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const len = b.length;
  const view = new DataView(b.buffer, b.byteOffset, len);

  let format = null;
  let width = 0;
  let height = 0;
  let details = [];
  let inferredMime = mimeHint || null;

  const ascii = (start, count) => {
    let s = "";
    for (let i = start; i < Math.min(len, start + count); i++) {
      s += String.fromCharCode(b[i]);
    }
    return s;
  };

  // 1. PNG / APNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 26 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4E &&
    b[3] === 0x47
  ) {
    format = "PNG";
    inferredMime = inferredMime || "image/png";
    if (view.getUint32(4) === 0x0d0a1a0a && view.getUint32(8) === 13 && ascii(12, 4) === "IHDR") {
      width = view.getUint32(16);
      height = view.getUint32(20);
    }
    const bitDepth = b[24];
    const colorType = b[25];
    const interlace = b[28];

    const colorMap = {
      0: "Grayscale",
      2: "RGB",
      3: "Indexed",
      4: "Grayscale+Alpha",
      6: "RGBA"
    };
    if (bitDepth) details.push(`${bitDepth}-bit ${colorMap[colorType] || ""}`.trim());
    if (interlace === 1) details.push("Adam7 Interlaced");

    // Scan for acTL chunk before IDAT to identify APNG
    const fullAscii = ascii(0, len);
    const actlIdx = fullAscii.indexOf("acTL");
    const idatIdx = fullAscii.indexOf("IDAT");
    if (actlIdx !== -1 && (idatIdx === -1 || actlIdx < idatIdx)) {
      format = "APNG";
      inferredMime = "image/apng";
      details.push("Animated");
    }
  }
  // 2. JPEG: FF D8 FF
  else if (len >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
    format = "JPEG";
    inferredMime = inferredMime || "image/jpeg";
    let offset = 2;
    while (offset + 4 < len) {
      if (b[offset] !== 0xFF) {
        offset++;
        continue;
      }
      const marker = b[offset + 1];
      if (marker === 0xFF) {
        offset++;
        continue;
      }
      if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7)) {
        offset += 2;
        continue;
      }
      if (marker === 0xDA || marker === 0xD9) break;
      const segLen = (b[offset + 2] << 8) | b[offset + 3];
      if (segLen < 2) break;

      // SOF markers carry the encoded raster dimensions.
      if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)
          && segLen >= 8 && offset + 10 <= len) {
        height = view.getUint16(offset + 5);
        width = view.getUint16(offset + 7);
      }

      // SOF0 (Baseline) or SOF2 (Progressive)
      if (marker === 0xC0 || marker === 0xC2) {
        const mode = marker === 0xC2 ? "Progressive" : "Baseline";
        details.push(mode);
        if (offset + 9 < len) {
          const precision = b[offset + 4];
          const components = b[offset + 9];
          details.push(`${precision}-bit`);
          if (components === 3 && offset + 18 <= len) {
            const s1 = b[offset + 11];
            const s2 = b[offset + 14];
            const s3 = b[offset + 17];
            const h1 = s1 >> 4, v1 = s1 & 0x0F;
            const h2 = s2 >> 4, v2 = s2 & 0x0F;
            const h3 = s3 >> 4, v3 = s3 & 0x0F;
            if (h2 === 1 && v2 === 1 && h3 === 1 && v3 === 1) {
              if (h1 === 2 && v1 === 2) details.push("4:2:0");
              else if (h1 === 2 && v1 === 1) details.push("4:2:2");
              else if (h1 === 1 && v1 === 1) details.push("4:4:4");
            }
          } else if (components === 1) {
            details.push("Grayscale");
          }
        }
        break;
      }
      offset += 2 + segLen;
    }
  }
  // 3. WebP: RIFF....WEBP
  else if (len >= 16 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    inferredMime = inferredMime || "image/webp";
    format = "WebP";
    const riffEnd = view.getUint32(4, true) + 8;
    for (let offset = 12; offset + 8 <= Math.min(len, riffEnd);) {
      const chunk = ascii(offset, 4);
      const size = view.getUint32(offset + 4, true);
      const data = offset + 8;
      const next = data + size + (size % 2);
      if (next > riffEnd) break;

      if (chunk === "VP8X" && size === 10 && data + 10 <= len) {
        const flags = b[data];
        if (flags & 0x02) details.push("Animated");
        if (flags & 0x10) details.push("Alpha");
        width = 1 + (view.getUint32(data + 4, true) & 0xffffff);
        height = 1 + (view.getUint32(data + 6, true) >>> 8);
      } else if (chunk === "VP8 " && size >= 10 && data + 10 <= len
          && b[data + 3] === 0x9d && b[data + 4] === 0x01 && b[data + 5] === 0x2a) {
        format = "WebP (Lossy)";
        details.push("8-bit YUV 4:2:0");
        if (!width && !height) {
          width = view.getUint16(data + 6, true) & 0x3fff;
          height = view.getUint16(data + 8, true) & 0x3fff;
        }
        break;
      } else if (chunk === "VP8L" && size >= 5 && data + 5 <= len && b[data] === 0x2f) {
        format = "WebP (Lossless)";
        details.push("8-bit RGBA");
        if (!width && !height) {
          const packed = view.getUint32(data + 1, true);
          width = 1 + (packed & 0x3fff);
          height = 1 + ((packed >>> 14) & 0x3fff);
        }
        break;
      }
      offset = next;
    }
  }
  // 4. AVIF: ....ftypavif / avis / mif1
  else if (len >= 12 && ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    const headerStr = ascii(8, Math.min(len - 8, 64));
    if (brand === "avif" || brand === "avis" || headerStr.includes("avif") || headerStr.includes("avis")) {
      format = "AVIF";
      inferredMime = inferredMime || "image/avif";
      if (brand === "avis" || headerStr.includes("avis")) {
        details.push("Animated Sequence");
      }
      // Check av1C box for bit depth / chroma subsampling if present in first 512 bytes
      const fullStr = ascii(0, len);
      const av1cPos = fullStr.indexOf("av1C");
      if (av1cPos >= 4 && av1cPos + 8 <= len && b[av1cPos + 4] === 0x81) {
        const byte2 = b[av1cPos + 6];
        const highBitdepth = Boolean(byte2 & 0x40);
        const twelveBit = Boolean(byte2 & 0x20);
        const monochrome = Boolean(byte2 & 0x10);
        const subX = Boolean(byte2 & 0x08);
        const subY = Boolean(byte2 & 0x04);

        const depth = highBitdepth ? (twelveBit ? 12 : 10) : 8;
        details.push(`${depth}-bit`);
        if (monochrome) {
          details.push("Monochrome");
        } else if (!subX && !subY) {
          details.push("4:4:4");
        } else if (subX && !subY) {
          details.push("4:2:2");
        } else if (subX && subY) {
          details.push("4:2:0");
        }
      }
    }
  }
  // 5. JPEG XL: FF 0A or 00 00 00 0C 4A 58 4C 20 0D 0A 87 0A
  else if (
    (len >= 2 && b[0] === 0xFF && b[1] === 0x0A) ||
    (len >= 12 && b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x00 && b[3] === 0x0C && ascii(4, 4) === "JXL ")
  ) {
    format = "JPEG XL";
    inferredMime = inferredMime || "image/jxl";
    details.push(b[0] === 0xFF ? "Codestream" : "ISOBMFF Container");
  }
  // 6. GIF: GIF87a / GIF89a
  else if (len >= 13 && (ascii(0, 6) === "GIF89a" || ascii(0, 6) === "GIF87a")) {
    format = "GIF";
    inferredMime = inferredMime || "image/gif";
    width = view.getUint16(6, true);
    height = view.getUint16(8, true);
    const packed = b[10];
    const bpp = (packed & 0x07) + 1;
    details.push(`${bpp}-bit Palette`);
    // Count GCE (21 F9 04) blocks to detect animation
    let gceCount = 0;
    for (let i = 0; i < len - 3; i++) {
      if (b[i] === 0x21 && b[i + 1] === 0xF9 && b[i + 2] === 0x04) {
        gceCount++;
      }
    }
    if (gceCount > 1) details.push("Animated");
  }
  // 7. BMP: 42 4D ("BM")
  else if (len >= 29 && b[0] === 0x42 && b[1] === 0x4D) {
    format = "BMP";
    inferredMime = inferredMime || "image/bmp";
    const dibSize = view.getUint32(14, true);
    if (dibSize === 12) {
      width = view.getUint16(18, true);
      height = view.getUint16(20, true);
    } else if (dibSize >= 40) {
      width = view.getInt32(18, true);
      height = Math.abs(view.getInt32(22, true));
    }
    const bpp = dibSize === 12 ? view.getUint16(24, true) : (b[28] | (b[29] << 8));
    if (bpp) details.push(`${bpp}-bit`);
  }
  // 8. ICO: 00 00 01 00
  else if (len >= 6 && b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00) {
    format = "ICO";
    inferredMime = inferredMime || "image/x-icon";
    const count = b[4] | (b[5] << 8);
    if (count > 0) details.push(`${count} icon${count > 1 ? "s" : ""}`);
  }
  // 9. SVG (text/xml or <svg)
  else if (len >= 4) {
    const textHead = ascii(0, Math.min(len, 256)).trim().toLowerCase();
    if (textHead.startsWith("<svg") || textHead.includes("<svg") || inferredMime === "image/svg+xml") {
      format = "SVG";
      inferredMime = "image/svg+xml";
      details.push("Vector XML");
    }
  }

  // Fallback to MIME or URL extension if header bytes were unavailable
  if (!format) {
    format = resolveFormatFromMimeOrUrl(inferredMime, urlHint);
  }

  const mimeLabel = inferredMime || mimeFromFormat(format) || "unknown";
  const detailsText = details.length > 0
    ? `${details.join(" \u00B7 ")} (${mimeLabel})`
    : mimeLabel;

  const pixelCount = width > 0 && height > 0 ? width * height : 0;
  return { format, detailsText, mime: mimeLabel, pixelCount };
}

function resolveFormatFromMimeOrUrl(mime, url) {
  const m = (mime || "").toLowerCase();
  if (m.includes("avif")) return "AVIF";
  if (m.includes("webp")) return "WebP";
  if (m.includes("jxl")) return "JPEG XL";
  if (m.includes("jpeg") || m.includes("jpg")) return "JPEG";
  if (m.includes("apng")) return "APNG";
  if (m.includes("png")) return "PNG";
  if (m.includes("gif")) return "GIF";
  if (m.includes("svg")) return "SVG";
  if (m.includes("bmp")) return "BMP";
  if (m.includes("icon") || m.includes("ico")) return "ICO";

  if (url) {
    try {
      const pathname = new URL(url, location.href).pathname.toLowerCase();
      if (pathname.endsWith(".avif")) return "AVIF";
      if (pathname.endsWith(".webp")) return "WebP";
      if (pathname.endsWith(".jxl")) return "JPEG XL";
      if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "JPEG";
      if (pathname.endsWith(".apng")) return "APNG";
      if (pathname.endsWith(".png")) return "PNG";
      if (pathname.endsWith(".gif")) return "GIF";
      if (pathname.endsWith(".svg")) return "SVG";
      if (pathname.endsWith(".bmp")) return "BMP";
      if (pathname.endsWith(".ico")) return "ICO";
    } catch (e) {}
  }
  return "Unknown";
}

function mimeFromFormat(format) {
  const map = {
    "AVIF": "image/avif",
    "WebP": "image/webp",
    "WebP (Lossy)": "image/webp",
    "WebP (Lossless)": "image/webp",
    "JPEG XL": "image/jxl",
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "APNG": "image/apng",
    "GIF": "image/gif",
    "SVG": "image/svg+xml",
    "BMP": "image/bmp",
    "ICO": "image/x-icon"
  };
  return map[format] || null;
}

function extensionFromFormat(format) {
  const map = {
    "AVIF": ".avif",
    "WebP": ".webp",
    "WebP (Lossy)": ".webp",
    "WebP (Lossless)": ".webp",
    "JPEG XL": ".jxl",
    "JPEG": ".jpg",
    "PNG": ".png",
    "APNG": ".apng",
    "GIF": ".gif",
    "SVG": ".svg",
    "BMP": ".bmp",
    "ICO": ".ico"
  };
  return map[format] || "";
}

function buildDownloadFilename(url, format) {
  const ext = extensionFromFormat(format);
  if (!url || url.startsWith("data:")) {
    return `image${ext || ".png"}`;
  }
  try {
    const parsed = new URL(url, location.href);
    const rawName = decodeURIComponent(parsed.pathname.split("/").pop() || "").trim();
    const sanitized = rawName.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_");
    if (sanitized) {
      if (/\.[a-z0-9]{2,5}$/i.test(sanitized)) {
        return sanitized;
      }
      return `${sanitized}${ext || ".img"}`;
    }
  } catch (e) {}
  return `image${ext || ".img"}`;
}

// Decode data: URI directly
function parseDataUri(dataUrl) {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return null;
  const meta = dataUrl.slice(5, commaIdx);
  const dataPart = dataUrl.slice(commaIdx + 1);
  const isBase64 = meta.includes(";base64");
  const mime = meta.split(";")[0].trim().toLowerCase() || "image/png";

  let byteSize = 0;
  let headerBytes = new Uint8Array(0);
  try {
    if (isBase64) {
      const clean = dataPart.replace(/\s+/g, "");
      byteSize = Math.floor((clean.length * 3) / 4);
      const sliceStr = atob(clean.slice(0, 700));
      headerBytes = new Uint8Array(sliceStr.length);
      for (let i = 0; i < sliceStr.length; i++) {
        headerBytes[i] = sliceStr.charCodeAt(i);
      }
    } else {
      const decoded = decodeURIComponent(dataPart);
      byteSize = new Blob([decoded]).size;
      const enc = new TextEncoder().encode(decoded.slice(0, 512));
      headerBytes = enc;
    }
  } catch (e) {}

  return { contentType: mime, contentLength: byteSize, headerBytes };
}
