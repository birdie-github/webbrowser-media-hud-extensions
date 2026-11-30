"use strict";

(() => {
  if (window.__imageFormatHudInitialized) return;
  window.__imageFormatHudInitialized = true;

  const DEFAULT_SETTINGS = { ...hudDefaults, ...imageActivationDefaults };

  let settings = { ...DEFAULT_SETTINGS };

  // State Management
  let hoveredImg = null;
  let pinnedImg = null;
  let activeTargetUrl = "";
  let activeMutationObserver = null;
  let activeResizeObserver = null;
  let lastContextCandidate = null;
  let lastContextPoint = { x: 0, y: 0, time: 0 };
  let isPointerOverBadge = false;
  let rafId = null;
  let hoverFrameId = null;
  let hoverX = 0;
  let hoverY = 0;
  let diagnosticRequestId = 0;

  // Per-URL parsed diagnostics cache
  const diagnosticsCache = new Map();

  // Per-Element CSS background-image metadata & intrinsic dimension cache
  const bgElementCache = new WeakMap();

  // Closed Shadow DOM UI references
  let hostEl = null;
  let containerEl = null;
  let badgeBtn = null;
  let panelEl = null;
  let downloadBtn = null;
  let rowElements = {};
  let autoLayer = null;
  let autoBadges = null;

  function revalidateActiveImages() {
    if (pinnedImg && !isQualifyingImage(pinnedImg)) {
      closeExpandedHud();
    }
    if (hoveredImg && (settings.imageButtonMode === "never" || !isQualifyingImage(hoveredImg))) {
      if (!pinnedImg) hideAll();
      hoveredImg = null;
    }
    schedulePositionUpdate();
  }

  function createDownloadLink() {
    downloadBtn = document.createElement("a");
    downloadBtn.className = "hud-icon-btn";
    downloadBtn.title = "Download Image (Left-click to save, Middle-click to open)";
    downloadBtn.target = "_blank";
    downloadBtn.rel = "noopener noreferrer";
    downloadBtn.textContent = "\u2B07\uFE0F";
    downloadBtn.addEventListener("click", (e) => {
      // Allow middle-click or Ctrl/Cmd-click to open raw image in a new tab naturally
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) {
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      triggerImageDownload(pinnedImg);
    }, true);

    return downloadBtn;
  }

  function ensureHudDOM() {
    if (hostEl && document.body && document.body.contains(hostEl)) return;
    if (!document.body) return;

    const { host, shadow } = createHudHost();
    hostEl = host;
    hostEl.style.all = "initial";
    hostEl.style.position = "fixed";
    hostEl.style.top = "0px";
    hostEl.style.left = "0px";
    hostEl.style.width = "0px";
    hostEl.style.height = "0px";
    hostEl.style.zIndex = "2147483647";
    hostEl.style.pointerEvents = "none";

    containerEl = document.createElement("div");
    containerEl.className = "hud-anchor hud-typography hud-hidden";

    // State 2: Floating Hover Badge (ℹ️)
    badgeBtn = createHudBadge("Inspect Image Format & Resolution", () => {
      if (hoveredImg) openExpandedHud(hoveredImg);
    });
    badgeBtn.classList.add("hud-hidden");
    badgeBtn.addEventListener("mouseenter", () => {
      isPointerOverBadge = true;
    });
    badgeBtn.addEventListener("mouseleave", (e) => {
      isPointerOverBadge = false;
      scheduleHoverHitTest(e.clientX, e.clientY);
    });

    // State 3: Expanded HUD Panel
    const hud = createHudPanel({
      intrinsic: "INTRINSIC", displayed: "DISPLAYED", format: "FORMAT",
      size: "SIZE", details: "DETAILS"
    }, closeExpandedHud, createDownloadLink());
    panelEl = hud.panel;
    panelEl.classList.add("hud-hidden");
    rowElements = hud.rows;

    containerEl.appendChild(badgeBtn);
    containerEl.appendChild(panelEl);
    autoLayer = document.createElement("div");
    shadow.append(autoLayer, containerEl);
    applyHudAppearance(containerEl, settings);
    document.body.appendChild(hostEl);
  }

  function updateAutoBadge(img, button) {
    if (pinnedImg || !img.isConnected || !isQualifyingImage(img)) return null;
    const box = getRenderedImageBox(img);
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = Math.min(document.documentElement.clientWidth, box.right);
    const bottom = Math.min(document.documentElement.clientHeight, box.bottom);
    const margin = 8;
    const spaceNeeded = hudBadgeSize + margin;
    if (right - left < spaceNeeded || bottom - top < spaceNeeded) return null;
    const position = getHudCornerPosition(
      { left, top, right, bottom }, hudBadgeSize, hudBadgeSize, settings.hudPosition, margin
    );
    const x = Math.round(position.left);
    const y = Math.round(position.top);
    const center = hudBadgeSize / 2;
    // Avoid putting the badge over a dialog, clipped slide or unrelated image.
    const hit = document.elementsFromPoint(x + center, y + center).find(el => el !== hostEl);
    if (hit !== img) return null;

    ensureHudDOM();
    if (!autoLayer) return null;
    if (!button) {
      button = createHudBadge("Inspect Image Format & Resolution", () => openExpandedHud(img));
      button.style.position = "fixed";
    }
    if (button.parentNode !== autoLayer) autoLayer.appendChild(button);
    button.style.left = x + "px";
    button.style.top = y + "px";
    return button;
  }

  // Extract first valid HTTP/HTTPS/Data URL from CSS background-image
  function extractCssBackgroundUrl(bgImageValue) {
    if (!bgImageValue || bgImageValue === "none") return null;
    const match = /url\(\s*(['"]?)(.*?)\1\s*\)/i.exec(bgImageValue);
    if (!match || !match[2]) return null;
    const rawUrl = match[2].trim();
    if (!rawUrl) return null;
    try {
      return new URL(rawUrl, location.href).href;
    } catch (e) {
      return rawUrl;
    }
  }

  // Probe & cache intrinsic dimensions for CSS background-image elements
  function getOrProbeBackgroundMeta(el, bgUrl) {
    let meta = bgElementCache.get(el);
    if (meta && meta.url === bgUrl) {
      return meta;
    }
    meta = {
      url: bgUrl,
      naturalWidth: 0,
      naturalHeight: 0,
      loaded: false,
      probing: true
    };
    bgElementCache.set(el, meta);

    const probe = new Image();
    probe.decoding = "async";
    probe.onload = () => {
      meta.naturalWidth = probe.naturalWidth || probe.width || 0;
      meta.naturalHeight = probe.naturalHeight || probe.height || 0;
      meta.loaded = true;
      meta.probing = false;
      if (pinnedImg === el) {
        populateDiagnostics(el);
      } else if (hoveredImg === el) {
        schedulePositionUpdate();
      }
    };
    probe.onerror = () => {
      meta.probing = false;
    };
    probe.src = bgUrl;
    return meta;
  }

  function getTargetUrl(node) {
    if (!node) return "";
    if (node.nodeName === "IMG") {
      return node.currentSrc || node.src || "";
    }
    const style = window.getComputedStyle(node);
    return extractCssBackgroundUrl(style.backgroundImage) || "";
  }

  function getTargetIntrinsicSize(node) {
    if (!node) return { nw: 0, nh: 0 };
    if (node.nodeName === "IMG") {
      return { nw: node.naturalWidth || 0, nh: node.naturalHeight || 0 };
    }
    const bgUrl = getTargetUrl(node);
    if (!bgUrl) return { nw: 0, nh: 0 };
    const meta = getOrProbeBackgroundMeta(node, bgUrl);
    return { nw: meta.naturalWidth, nh: meta.naturalHeight };
  }

  // Strict CSS Bounding Box Filtering
  function isQualifyingImage(node) {
    if (!node || !node.isConnected || node.nodeType !== 1) return false;
    if (node === document.body || node === document.documentElement) return false;

    const style = window.getComputedStyle(node);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity) === 0
    ) {
      return false;
    }

    if (node.nodeName !== "IMG") {
      const bgUrl = extractCssBackgroundUrl(style.backgroundImage);
      if (!bgUrl) return false;
      getOrProbeBackgroundMeta(node, bgUrl);
    }

    const rect = node.getBoundingClientRect();
    return (
      rect.width >= settings.minWidth &&
      rect.height >= settings.minHeight
    );
  }

  // Verify that the active image has not been hidden by an ancestor, clipped out by a carousel, or had its URL swapped
  function isTargetStillPresent(img, expectedUrl) {
    if (!img || !img.isConnected) return false;
    if (!isQualifyingImage(img)) return false;

    const currentUrl = getTargetUrl(img);
    if (!currentUrl || (expectedUrl && currentUrl !== expectedUrl)) {
      return false;
    }

    // Walk ancestors to catch opacity: 0, visibility: hidden, or carousel overflow clipping
    // Note: Do NOT clamp to window.innerWidth/innerHeight here so normal page scrolling doesn't kill a pinned HUD
    const imgRect = img.getBoundingClientRect();
    let clipLeft = imgRect.left;
    let clipTop = imgRect.top;
    let clipRight = imgRect.right;
    let clipBottom = imgRect.bottom;

    let curr = img.parentElement || (img.getRootNode && img.getRootNode().host) || null;
    while (curr && curr !== document.documentElement && curr !== document.body) {
      const st = window.getComputedStyle(curr);
      if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) {
        return false;
      }
      const ovX = st.overflowX;
      const ovY = st.overflowY;
      if (
        ovX === "hidden" || ovX === "clip" || ovX === "scroll" || ovX === "auto" ||
        ovY === "hidden" || ovY === "clip" || ovY === "scroll" || ovY === "auto"
      ) {
        const cRect = curr.getBoundingClientRect();
        clipLeft = Math.max(clipLeft, cRect.left);
        clipTop = Math.max(clipTop, cRect.top);
        clipRight = Math.min(clipRight, cRect.right);
        clipBottom = Math.min(clipBottom, cRect.bottom);
      }
      curr = curr.parentElement || (curr.getRootNode && curr.getRootNode().host) || null;
    }

    // If clipped by an ancestor container (e.g. inactive carousel slide) to < 48px, dismiss HUD
    if (clipRight - clipLeft < 48 || clipBottom - clipTop < 48) {
      return false;
    }

    // If the clipped box is currently inside the viewport, verify the target is still in the hit-test stack
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const visLeft = Math.max(0, clipLeft);
    const visTop = Math.max(0, clipTop);
    const visRight = Math.min(vw, clipRight);
    const visBottom = Math.min(vh, clipBottom);

    if (visRight - visLeft >= 48 && visBottom - visTop >= 48) {
      const probeX = visLeft + (visRight - visLeft) * 0.5;
      const probeY = visTop + (visBottom - visTop) * 0.5;
      const stack = document.elementsFromPoint(probeX, probeY);
      let foundInStack = false;
      for (const el of stack) {
        const shadow = hudWebExt.getShadowRoot(el);
        if (el === img || el.contains(img) || (shadow && shadow.contains(img))) {
          foundInStack = true;
          break;
        }
      }
      if (!foundInStack) {
        return false;
      }
    }

    return true;
  }

  function startActiveTargetWatchers(img) {
    stopActiveTargetWatchers();
    if (!img) return;

    if (typeof ResizeObserver === "function") {
      activeResizeObserver = new ResizeObserver(() => schedulePositionUpdate());
      activeResizeObserver.observe(img);
    }

    if (typeof MutationObserver === "function" && document.documentElement) {
      activeMutationObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.target === hostEl) continue;
          schedulePositionUpdate();
          break;
        }
      });
      activeMutationObserver.observe(document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["style", "class", "src", "srcset", "hidden", "aria-hidden"]
      });
    }
  }

  function stopActiveTargetWatchers() {
    if (activeResizeObserver) {
      activeResizeObserver.disconnect();
      activeResizeObserver = null;
    }
    if (activeMutationObserver) {
      activeMutationObserver.disconnect();
      activeMutationObserver = null;
    }
  }

  // Resolve direct hits first, including images inside open or closed shadow roots.
  function findQualifyingImageAtPoint(x, y) {
    const visitedRoots = new Set();
    const wrappers = new Set();

    function searchRoot(root) {
      if (visitedRoots.has(root) || typeof root.elementsFromPoint !== "function") return null;
      visitedRoots.add(root);

      for (const el of root.elementsFromPoint(x, y)) {
        if (el === hostEl || el === document.body || el === document.documentElement) continue;
        if (el.nodeName === "IMG") {
          if (isQualifyingImage(el)) return el;
          continue;
        }

        const shadow = hudWebExt.getShadowRoot(el);
        if (shadow) {
          const hit = searchRoot(shadow);
          if (hit) return hit;
        }
        wrappers.add(el);
      }
      return null;
    }

    const directHit = searchRoot(document);
    if (directHit) return directHit;

    // Some galleries put an overlay over an image that is itself absent from
    // the hit stack. Inspect nearby descendants with one budget per hit test.
    const maxDepth = 3;
    let remaining = 64;
    const searchedDepth = new Map();

    function searchChildren(parent, depth) {
      if (depth === 0 || (searchedDepth.get(parent) || 0) >= depth) return null;
      searchedDepth.set(parent, depth);
      for (let child = parent.firstElementChild; child && remaining > 0; child = child.nextElementSibling) {
        remaining--;
        if (child.nodeName === "IMG") {
          if (isPointInsideRect(x, y, child.getBoundingClientRect()) && isQualifyingImage(child)) {
            return child;
          }
        } else {
          const match = searchChildren(child, depth - 1);
          if (match) return match;
        }
      }
      return null;
    }

    for (const wrapper of wrappers) {
      if (remaining === 0) break;
      const hit = searchChildren(wrapper, maxDepth);
      if (hit) return hit;
    }

    // CSS backgrounds are supported even when the descendant budget runs out.
    for (const wrapper of wrappers) {
      if (isQualifyingImage(wrapper)) return wrapper;
    }
    return null;
  }

  function isPointInsideRect(x, y, rect) {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  // Calculate exact rendered image box accounting for padding, borders, object-fit / background-size, and position
  function getRenderedImageBox(img) {
    const rect = img.getBoundingClientRect();
    const style = window.getComputedStyle(img);
    const isImgTag = img.nodeName === "IMG";

    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const padTop = parseFloat(style.paddingTop) || 0;
    const padBottom = parseFloat(style.paddingBottom) || 0;

    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderRight = parseFloat(style.borderRightWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const borderBottom = parseFloat(style.borderBottomWidth) || 0;

    // CSS backgrounds default to padding-box; <img> content uses content-box
    const boxLeft = rect.left + borderLeft + (isImgTag ? padLeft : 0);
    const boxTop = rect.top + borderTop + (isImgTag ? padTop : 0);
    const boxWidth = Math.max(0, rect.width - borderLeft - borderRight - (isImgTag ? padLeft + padRight : 0));
    const boxHeight = Math.max(0, rect.height - borderTop - borderBottom - (isImgTag ? padTop + padBottom : 0));

    const { nw, nh } = getTargetIntrinsicSize(img);

    if (!nw || !nh || boxWidth <= 0 || boxHeight <= 0) {
      return {
        left: boxLeft,
        top: boxTop,
        right: boxLeft + boxWidth,
        bottom: boxTop + boxHeight,
        width: boxWidth,
        height: boxHeight,
        elementRect: rect
      };
    }

    const fit = isImgTag
      ? (style.objectFit || "fill").toLowerCase()
      : (style.backgroundSize || "auto").toLowerCase().trim();

    let renderedWidth = boxWidth;
    let renderedHeight = boxHeight;

    if (fit === "contain" || fit === "scale-down") {
      const scale = Math.min(boxWidth / nw, boxHeight / nh);
      const effectiveScale = fit === "scale-down" ? Math.min(1, scale) : scale;
      renderedWidth = nw * effectiveScale;
      renderedHeight = nh * effectiveScale;
    } else if (fit === "none" || fit === "auto" || fit === "auto auto") {
      renderedWidth = nw;
      renderedHeight = nh;
    } else if (fit === "cover") {
      const scale = Math.max(boxWidth / nw, boxHeight / nh);
      renderedWidth = isImgTag ? boxWidth : nw * scale;
      renderedHeight = isImgTag ? boxHeight : nh * scale;
    } else if (!isImgTag) {
      // Handle explicit background-size (e.g. "100% auto", "800px 600px")
      const sizeParts = fit.split(/\s+/);
      const wToken = sizeParts[0];
      const hToken = sizeParts[1] || "auto";
      let calcW = null;
      let calcH = null;
      if (wToken.endsWith("%")) calcW = boxWidth * (parseFloat(wToken) / 100);
      else if (wToken.endsWith("px")) calcW = parseFloat(wToken);
      if (hToken.endsWith("%")) calcH = boxHeight * (parseFloat(hToken) / 100);
      else if (hToken.endsWith("px")) calcH = parseFloat(hToken);

      if (calcW !== null && calcH !== null) {
        renderedWidth = calcW;
        renderedHeight = calcH;
      } else if (calcW !== null) {
        renderedWidth = calcW;
        renderedHeight = (nh / nw) * calcW;
      } else if (calcH !== null) {
        renderedHeight = calcH;
        renderedWidth = (nw / nh) * calcH;
      }
    }

    // Parse object-position or background-position
    const rawPos = isImgTag ? (style.objectPosition || "50% 50%") : (style.backgroundPosition || "50% 50%");
    const posParts = rawPos.trim().split(/\s+/);
    const offsetX = resolveObjectPositionAxis(posParts[0] || "50%", boxWidth - renderedWidth);
    const offsetY = resolveObjectPositionAxis(posParts[1] || "50%", boxHeight - renderedHeight);

    // Clamp to visible box in case of overflow
    const visibleLeft = Math.max(boxLeft, boxLeft + offsetX);
    const visibleTop = Math.max(boxTop, boxTop + offsetY);
    const visibleRight = Math.min(boxLeft + boxWidth, boxLeft + offsetX + renderedWidth);
    const visibleBottom = Math.min(boxTop + boxHeight, boxTop + offsetY + renderedHeight);

    return {
      left: visibleLeft,
      top: visibleTop,
      right: Math.max(visibleLeft, visibleRight),
      bottom: Math.max(visibleTop, visibleBottom),
      width: renderedWidth,
      height: renderedHeight,
      elementRect: rect
    };
  }

  function resolveObjectPositionAxis(token, freeSpace) {
    if (!token) return freeSpace * 0.5;
    if (token.endsWith("%")) {
      const pct = parseFloat(token);
      return Number.isFinite(pct) ? freeSpace * (pct / 100) : freeSpace * 0.5;
    }
    if (token.endsWith("px")) {
      const px = parseFloat(token);
      return Number.isFinite(px) ? px : 0;
    }
    if (token === "left" || token === "top") return 0;
    if (token === "right" || token === "bottom") return freeSpace;
    return freeSpace * 0.5;
  }

  // Position HUD or Badge anchored to the top-right corner of the rendered image box, clamped to viewport
  function updateHudPosition() {
    rafId = null;
    const activeImg = pinnedImg || hoveredImg;
    if (!activeImg || !containerEl || containerEl.classList.contains("hud-hidden")) {
      return;
    }

    if (!isTargetStillPresent(activeImg, activeTargetUrl)) {
      if (activeImg === pinnedImg) {
        closeExpandedHud();
      } else {
        hoveredImg = null;
        hideAll();
      }
      return;
    }

    const box = getRenderedImageBox(activeImg);
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;

    // Check if the rendered image is completely scrolled out of the viewport
    if (box.bottom < 0 || box.top > vh || box.right < 0 || box.left > vw) {
      containerEl.style.visibility = "hidden";
      return;
    }
    containerEl.style.visibility = "visible";

    // Update live DISPLAYED row if expanded HUD is open
    if (pinnedImg === activeImg && rowElements.displayed) {
      rowElements.displayed.val.textContent = formatDisplayedText(activeImg, box);
    }

    const hudRect = containerEl.getBoundingClientRect();
    const hudW = hudRect.width || (pinnedImg ? 260 : hudBadgeSize);
    const hudH = hudRect.height || (pinnedImg ? 130 : hudBadgeSize);
    const margin = 8;

    const position = getHudCornerPosition(box, hudW, hudH, settings.hudPosition, margin);
    let targetLeft = position.left;
    let targetTop = position.top;

    // Clamp within image bounds when possible, and strictly clamp within viewport
    const minLeft = Math.max(margin, box.left + margin);
    const maxLeft = Math.min(vw - hudW - margin, box.right - hudW - margin);
    if (maxLeft >= minLeft) {
      targetLeft = Math.min(Math.max(targetLeft, minLeft), maxLeft);
    } else {
      targetLeft = Math.min(Math.max(targetLeft, margin), Math.max(margin, vw - hudW - margin));
    }

    const minTop = Math.max(margin, box.top + margin);
    const maxTop = Math.min(vh - hudH - margin, box.bottom - hudH - margin);
    if (maxTop >= minTop) {
      targetTop = Math.min(Math.max(targetTop, minTop), maxTop);
    } else {
      targetTop = Math.min(Math.max(targetTop, margin), Math.max(margin, vh - hudH - margin));
    }

    containerEl.style.transform = `translate3d(${Math.round(targetLeft)}px, ${Math.round(targetTop)}px, 0)`;
  }

  function schedulePositionUpdate() {
    autoBadges?.refresh();
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(updateHudPosition);
  }

  // Lifecycle State Transitions
  function showHoverBadge(img) {
    if (pinnedImg) return;
    ensureHudDOM();
    if (!containerEl) return;

    hoveredImg = img;
    activeTargetUrl = getTargetUrl(img);
    panelEl.classList.add("hud-hidden");
    badgeBtn.classList.remove("hud-hidden");
    containerEl.classList.remove("hud-hidden");
    startActiveTargetWatchers(img);
    updateHudPosition();
  }

  function openExpandedHud(img) {
    if (!img) return;
    ensureHudDOM();
    if (!containerEl) return;

    isPointerOverBadge = false;
    pinnedImg = img;
    autoBadges?.refresh();
    hoveredImg = img;
    activeTargetUrl = getTargetUrl(img);
    badgeBtn.classList.add("hud-hidden");
    panelEl.classList.remove("hud-hidden");
    containerEl.classList.remove("hud-hidden");

    startActiveTargetWatchers(img);
    populateDiagnostics(img);
    updateHudPosition();
  }

  function closeExpandedHud() {
    autoBadges?.refresh();
    pinnedImg = null;
    hoveredImg = null;
    activeTargetUrl = "";
    hideAll();
  }

  function hideAll() {
    isPointerOverBadge = false;
    stopActiveTargetWatchers();
    if (!containerEl) return;
    containerEl.classList.add("hud-hidden");
    badgeBtn.classList.add("hud-hidden");
    panelEl.classList.add("hud-hidden");
  }

  // Aspect Ratio & Scaling Helpers
  function formatIntrinsicText(img) {
    const { nw, nh } = getTargetIntrinsicSize(img);
    if (!nw || !nh) return "Unknown";
    const ar = computeAspectRatio(nw, nh);
    return `${nw} \u00D7 ${nh}${ar ? ` (${ar})` : ""}`;
  }

  function formatDisplayedText(img, box) {
    const rect = box ? box.elementRect : img.getBoundingClientRect();
    const cssW = Math.round(rect.width);
    const cssH = Math.round(rect.height);
    const dpr = window.devicePixelRatio || 1;
    const { nw } = getTargetIntrinsicSize(img);
    const renderedW = box && box.width > 0 ? box.width : rect.width;
    const physicalTargetW = renderedW * dpr;

    let scaleNote = "";
    if (nw > 0 && physicalTargetW > 0) {
      const factor = nw / physicalTargetW;
      if (Math.abs(factor - 1) <= 0.05) {
        scaleNote = ` (1:1 @${Number(dpr.toFixed(2))}x)`;
      } else if (factor > 1) {
        scaleNote = ` (Downscaled ${factor.toFixed(1)}x)`;
      } else {
        scaleNote = ` (Upscaled ${factor.toFixed(2)}x)`;
      }
    }

    return `${cssW} \u00D7 ${cssH} px${scaleNote}`;
  }

  // Picture <source> type lookup
  function getPictureSourceMime(img) {
    const parent = img.parentElement;
    if (!parent || parent.nodeName !== "PICTURE") return null;
    const currentSrc = img.currentSrc || img.src;
    const sources = parent.querySelectorAll("source");
    for (const srcEl of sources) {
      const typeAttr = srcEl.getAttribute("type");
      const srcset = srcEl.getAttribute("srcset") || "";
      if (typeAttr && currentSrc && srcset.includes(currentSrc)) {
        return typeAttr.split(";")[0].trim().toLowerCase();
      }
    }
    for (const srcEl of sources) {
      const typeAttr = srcEl.getAttribute("type");
      if (typeAttr && srcEl.media && window.matchMedia(srcEl.media).matches) {
        return typeAttr.split(";")[0].trim().toLowerCase();
      }
    }
    return null;
  }

  // Extract file size from PerformanceResourceTiming
  function getPerformanceTimingSize(url) {
    if (!url || url.startsWith("data:") || typeof performance.getEntriesByName !== "function") {
      return null;
    }
    const entries = performance.getEntriesByName(url, "resource");
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.encodedBodySize && entry.encodedBodySize > 0) {
        return entry.encodedBodySize;
      }
      if (entry.transferSize && entry.transferSize > 0) {
        return entry.transferSize;
      }
      if (entry.decodedBodySize && entry.decodedBodySize > 0) {
        return entry.decodedBodySize;
      }
    }
    return null;
  }

  async function requestBackgroundImageMetadata(url, needBytes) {
    try {
      return await hudWebExt.sendMessage({ type: "GET_IMAGE_METADATA", url, needBytes });
    } catch {
      return null;
    }
  }

  async function probeImageMetadata(url) {
    const isHttp = /^https?:\/\//i.test(url);
    const cached = isHttp ? await requestBackgroundImageMetadata(url, false) : null;
    let probe = await fetchImagePrefix(url, "same-origin", 1500);
    if (!probe?.headerBytes && isHttp) {
      probe = await requestBackgroundImageMetadata(url, true) || probe;
    }
    return {
      contentType: cached?.contentType || probe?.contentType,
      contentLength: cached?.contentLength ?? probe?.contentLength,
      headerBytes: probe?.headerBytes
    };
  }

  async function resolveImageDiagnostics(img) {
    const url = getTargetUrl(img);
    if (!url) {
      return {
        format: "Unknown",
        byteSize: null,
        detailsText: "No source URL"
      };
    }

    if (diagnosticsCache.has(url)) {
      return diagnosticsCache.get(url);
    }

    const pictureMime = getPictureSourceMime(img);
    let contentType = pictureMime || null;
    let byteSize = getPerformanceTimingSize(url);
    let headerBytes = null;

    if (url.startsWith("data:")) {
      const parsed = parseDataUri(url);
      if (parsed) {
        contentType = parsed.contentType || contentType;
        byteSize = parsed.contentLength || byteSize;
        headerBytes = parsed.headerBytes;
      }
    } else {
      const probe = await probeImageMetadata(url);
      contentType = probe.contentType || contentType;
      byteSize = byteSize || probe.contentLength || null;
      headerBytes = probe.headerBytes;
    }

    const analyzed = analyzeHeaderBytes(headerBytes, contentType, url);
    const result = {
      format: analyzed.format,
      byteSize,
      pixelCount: analyzed.pixelCount,
      detailsText: analyzed.detailsText
    };

    if (result.format !== "Unknown" && result.byteSize) {
      diagnosticsCache.set(url, result);
    }
    return result;
  }

  async function populateDiagnostics(img) {
    const reqId = ++diagnosticRequestId;
    const box = getRenderedImageBox(img);
    const initialUrl = getTargetUrl(img);

    if (downloadBtn) {
      downloadBtn.href = initialUrl || "#";
      downloadBtn.download = buildDownloadFilename(initialUrl, null);
    }

    rowElements.intrinsic.val.textContent = formatIntrinsicText(img);
    rowElements.displayed.val.textContent = formatDisplayedText(img, box);
    rowElements.format.val.textContent = "Inspecting\u2026";
    rowElements.size.val.textContent = "Inspecting\u2026";
    rowElements.details.val.textContent = "Inspecting\u2026";

    const diag = await resolveImageDiagnostics(img);
    if (reqId !== diagnosticRequestId || pinnedImg !== img) return;

    if (downloadBtn) {
      downloadBtn.href = initialUrl || "#";
      downloadBtn.download = buildDownloadFilename(initialUrl, diag.format);
    }

    rowElements.intrinsic.val.textContent = formatIntrinsicText(img);
    rowElements.displayed.val.textContent = formatDisplayedText(img, getRenderedImageBox(img));
    rowElements.format.val.textContent = diag.format;
    rowElements.details.val.textContent = diag.detailsText;

    const formattedSize = formatBytes(diag.byteSize);

    if (formattedSize && diag.pixelCount > 0) {
      const bpp = (diag.byteSize * 8) / diag.pixelCount;
      rowElements.size.val.textContent = `${formattedSize} (${bpp.toFixed(2)} bpp)`;
    } else if (formattedSize) {
      rowElements.size.val.textContent = formattedSize;
    } else {
      rowElements.size.val.textContent = "Unavailable";
    }

    schedulePositionUpdate();
  }

  async function triggerImageDownload(img) {
    if (!img) return;
    const url = getTargetUrl(img);
    if (!url) return;

    const cachedDiag = diagnosticsCache.get(url);
    const filename = buildDownloadFilename(url, cachedDiag ? cachedDiag.format : null);

    const triggerAnchor = (href, dlName, newTab = false) => {
      const a = document.createElement("a");
      a.href = href;
      if (dlName) a.download = dlName;
      if (newTab) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      document.body.appendChild(a);
      a.click();
      a.remove();
    };

    if (url.startsWith("data:")) {
      triggerAnchor(url, filename);
      return;
    }

    try {
      const response = await fetch(url, { mode: "cors", credentials: "omit", cache: "force-cache" });
      if (!response.ok) throw new Error("Non-200 response");
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      triggerAnchor(blobUrl, filename);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (e) {
      // Fallback if CDN omits Access-Control-Allow-Origin headers
      triggerAnchor(url, filename, true);
    }
  }

  function scheduleHoverHitTest(x, y) {
    if (pinnedImg || settings.imageButtonMode === "never" || isPointerOverBadge) return;
    hoverX = x;
    hoverY = y;
    if (hoverFrameId !== null) return;

    hoverFrameId = window.requestAnimationFrame(() => {
      hoverFrameId = null;
      if (pinnedImg || settings.imageButtonMode === "never" || isPointerOverBadge) return;

      let candidate = findQualifyingImageAtPoint(hoverX, hoverY);
      if (settings.imageButtonMode === "auto" && candidate?.nodeName === "IMG"
          && candidate.getRootNode() === document) candidate = null;
      if (candidate && candidate !== hoveredImg) {
        showHoverBadge(candidate);
      } else if (candidate) {
        schedulePositionUpdate();
      } else if (hoveredImg) {
        hoveredImg = null;
        hideAll();
      }
    });
  }

  window.addEventListener("mousemove", (e) => {
    scheduleHoverHitTest(e.clientX, e.clientY);
  }, { capture: true, passive: true });

  window.addEventListener("contextmenu", (e) => {
    lastContextPoint = { x: e.clientX, y: e.clientY, time: Date.now() };
    lastContextCandidate = findQualifyingImageAtPoint(e.clientX, e.clientY);
  }, { capture: true, passive: true });

  window.addEventListener("scroll", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("resize", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("hashchange", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("popstate", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("transitionend", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("animationend", schedulePositionUpdate, { capture: true, passive: true });
  window.addEventListener("keydown", () => {
    if (pinnedImg || hoveredImg) {
      setTimeout(schedulePositionUpdate, 30);
    }
  }, { capture: true, passive: true });

  registerContextTargetAdapter({
    getLastCandidate: () => lastContextCandidate,
    getLastPoint: () => lastContextPoint,
    isQualifyingImage,
    findQualifyingImageAtPoint,
    openExpandedHud
  });
  watchHudSettings(DEFAULT_SETTINGS, nextSettings => {
    if (settings.imageButtonMode !== nextSettings.imageButtonMode && hoveredImg && !pinnedImg) {
      hoveredImg = null;
      hideAll();
    }
    settings = nextSettings;
    if (settings.imageButtonMode === "auto") {
      if (!autoBadges) autoBadges = observeImageBadges(updateAutoBadge);
    } else if (autoBadges) {
      autoBadges.stop();
      autoBadges = null;
    }
    if (containerEl) applyHudAppearance(containerEl, settings);
    revalidateActiveImages();
  });
})();