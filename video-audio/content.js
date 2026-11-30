(function () {
  'use strict';

  const defaults = { ...hudDefaults, ...videoActivationDefaults };
  let settings = defaults;
  let settingsReady = false;

  const DEBUG = false;
  const FRAME_TAG = window === window.top ? 'TOP' : `IFRAME(${window.location.hostname || 'blank'})`;

  function dbg(event, ...args) {
    if (!DEBUG) return;
    console.log(`%c[CodecHUD][${FRAME_TAG}] ${event}`, 'color: #38bdf8; font-weight: bold;', ...args);
  }

  function dbgWarn(event, ...args) {
    if (!DEBUG) return;
    console.warn(`%c[CodecHUD][${FRAME_TAG}] ${event}`, 'color: #f59e0b; font-weight: bold;', ...args);
  }

  dbg('Initialized on URL:', window.location.href, 'readyState:', document.readyState);

  const knownMediaElements = new Set();
  const observedMediaElements = new WeakSet();
  const mediaEvents = ['play', 'playing', 'pause', 'ended', 'emptied', 'timeupdate'];

  const codecBridge = createHudCodecBridge({
    onMediaObserved: observeMedia,
    onCodecsUpdated: () => {
      if (activeMedia && pollTimerId === null) tick();
    },
    dbg,
    dbgWarn
  });

  // 2. Event-Driven Media Element Discovery (No Periodic Full-DOM Scans)
  function collectMediaElementsOnce(root) {
    if (!root || !root.querySelectorAll) return;
    const media = root.querySelectorAll('video, audio');
    for (const el of media) {
      observeMedia(el);
    }
    if (media.length > 0) {
      dbg(`collectMediaElementsOnce found ${media.length} media element(s) in root:`, root);
    }
    const allNodes = root.querySelectorAll('*');
    for (const node of allNodes) {
      try {
        const shadow = hudWebExt.getShadowRoot(node);
        if (shadow) {
          collectMediaElementsOnce(shadow);
        }
      } catch (_) {}
    }
  }

  function handleMediaEvent(el, event) {
    knownMediaElements.add(el);
    if (event.type !== 'timeupdate' || pollTimerId === null) tick();
  }

  function observeMedia(el) {
    knownMediaElements.add(el);
    if (observedMediaElements.has(el)) return;
    observedMediaElements.add(el);
    // Media events from detached elements and inside shadow roots may not reach window.
    for (const type of mediaEvents) {
      el.addEventListener(type, event => {
        if (!event.composedPath().includes(window)) handleMediaEvent(el, event);
      });
    }
  }

  // 3. HUD Lifecycle, Timer Management & Layout Throttling
  let hudHost = null;
  let hudContainer = null;
  let infoButton = null;
  let closeButton = null;
  let expanded = false;
  let activeSource = "";
  let ui = null;
  let activeMedia = null;
  let hudDismissed = false;
  let lastFrameCount = 0;
  let lastTimestamp = 0;
  let currentFps = 0;
  let pollTimerId = null;
  let rafId = null;
  const mediaResizeObserver = new ResizeObserver(() => {
    if (pollTimerId === null) tick();
  });

  function startPolling() {
    if (hudDismissed) return;
    if (pollTimerId === null) {
      pollTimerId = setInterval(tick, 500);
    }
  }

  function stopPolling() {
    if (pollTimerId !== null) {
      clearInterval(pollTimerId);
      pollTimerId = null;
    }
  }

  function schedulePositionUpdate() {
    if (rafId !== null || !activeMedia) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (activeMedia && hudContainer && (!hudContainer.hidden || !infoButton.hidden)) {
        updateHUDPosition(activeMedia);
      }
    });
  }

  for (const type of mediaEvents) {
    window.addEventListener(type, event => {
      const el = event.composedPath().find(node => node.tagName === 'VIDEO' || node.tagName === 'AUDIO');
      if (!el) return;
      observeMedia(el);
      handleMediaEvent(el, event);
    }, true);
  }

  function buildPlaybackHud() {
    const { host, shadow } = createHudHost();
    hudHost = host;
    hudHost.id = '__media-telemetry-hud-host__';
    hudHost.style.cssText = [
      'position: fixed !important',
      'top: 10px',
      'right: 10px',
      'z-index: 2147483647 !important',
      'pointer-events: none !important',
      'display: block !important',
      'visibility: visible !important',
      'opacity: 1 !important',
      'margin: 0 !important',
      'padding: 0 !important'
    ].join(';');

    infoButton = createHudBadge('Show Playback Info HUD', () => {
      expanded = true;
      tick();
      if (!hudContainer.hidden) closeButton.focus();
    });
    infoButton.hidden = true;

    const hud = createHudPanel({
      resRow: "RES", fpsRow: "FPS", vcodecRow: "VCODEC", modeRow: "MODE",
      acodecRow: "ACODEC", containerRow: "CONTAINER"
    }, () => {
      if (settings.showInfoButton) {
        expanded = false;
        tick();
        if (!infoButton.hidden) infoButton.focus();
        return;
      }
      hudDismissed = true;
      hudContainer.hidden = true;
      stopPolling();
      dbg('HUD dismissed by user until reload');
    });
    hudContainer = hud.panel;
    hudContainer.hidden = true;
    closeButton = hud.close;
    ui = hud.rows;

    applyHudAppearance(hudContainer, settings);
    shadow.appendChild(hudContainer);
    shadow.appendChild(infoButton);
  }

  function ensureHUD() {
    if (hudDismissed) return false;
    let targetParent = document.fullscreenElement || document.body || document.documentElement;
    if (!targetParent) {
      dbgWarn('ensureHUD: No targetParent available');
      return false;
    }

    if (targetParent.tagName === 'VIDEO' || targetParent.tagName === 'AUDIO') {
      targetParent = targetParent.parentElement || document.body || document.documentElement;
    }

    if (!hudHost) buildPlaybackHud();

    if (hudHost.parentElement !== targetParent) {
      targetParent.appendChild(hudHost);
      dbg('Attached HUD host to parent:', targetParent.tagName);
    }

    return true;
  }

  function parseObjectPositionFactor(posToken) {
    if (!posToken) return 0.5;
    if (posToken === 'left' || posToken === 'top') return 0;
    if (posToken === 'right' || posToken === 'bottom') return 1;
    if (posToken === 'center') return 0.5;
    if (posToken.endsWith('%')) {
      const pct = parseFloat(posToken);
      if (!Number.isNaN(pct)) return pct / 100;
    }
    return 0.5;
  }

  function updateHUDPosition(mediaEl) {
    if (!hudHost || !hudContainer) return;

    const vpWidth = document.documentElement.clientWidth || window.innerWidth;
    const vpHeight = document.documentElement.clientHeight || window.innerHeight;
    const overlay = infoButton.hidden ? hudContainer : infoButton;
    let box = { left: 0, top: 0, right: vpWidth, bottom: vpHeight };
    let margin = 12;

    const isVideo = mediaEl.tagName === 'VIDEO' && mediaEl.videoWidth > 0 && mediaEl.videoHeight > 0;
    if (isVideo) {
      const rect = mediaEl.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        const videoRatio = mediaEl.videoWidth / mediaEl.videoHeight;
        const elementRatio = rect.width / rect.height;
        let renderWidth = rect.width;
        let renderHeight = rect.height;

        const style = window.getComputedStyle(mediaEl);
        const objectFit = style.objectFit || 'fill';

        const isSmallerThanBox = mediaEl.videoWidth < rect.width && mediaEl.videoHeight < rect.height;
        const effectiveFit = objectFit === 'scale-down'
          ? (isSmallerThanBox ? 'none' : 'contain')
          : objectFit;

        if (effectiveFit === 'contain') {
          if (elementRatio > videoRatio) {
            renderWidth = rect.height * videoRatio;
          } else {
            renderHeight = rect.width / videoRatio;
          }
        } else if (effectiveFit === 'none') {
          renderWidth = Math.min(rect.width, mediaEl.videoWidth);
          renderHeight = Math.min(rect.height, mediaEl.videoHeight);
        }

        const posParts = (style.objectPosition || '50% 50%').trim().split(/\s+/);
        const factorX = parseObjectPositionFactor(posParts[0]);
        const factorY = parseObjectPositionFactor(posParts[1] || posParts[0]);

        const offsetX = (rect.width - renderWidth) * factorX;
        const offsetY = (rect.height - renderHeight) * factorY;

        const left = rect.left + offsetX;
        const top = rect.top + offsetY;
        box = { left, top, right: left + renderWidth, bottom: top + renderHeight };
        margin = 10;
      }
    }

    const width = overlay.offsetWidth;
    const height = overlay.offsetHeight;
    const position = getHudCornerPosition(box, width, height, settings.hudPosition, margin);
    const left = Math.min(Math.max(8, position.left), Math.max(8, vpWidth - width - 8));
    const top = Math.min(Math.max(8, position.top), Math.max(8, vpHeight - height - 8));

    hudHost.style.setProperty('left', `${Math.round(left)}px`, 'important');
    hudHost.style.setProperty('top', `${Math.round(top)}px`, 'important');
    hudHost.style.removeProperty('right');
  }

  function meetsMinimumDimensions(el) {
    if (el.tagName !== 'VIDEO') return true;
    const { width, height } = el.getBoundingClientRect();
    return width >= settings.minWidth && height >= settings.minHeight;
  }

  function findPlayingMedia() {
    let video = null;
    let fallback = null;
    let hasPlayback = false;
    for (const el of knownMediaElements) {
      if (el.paused || el.ended) {
        if (!el.isConnected) knownMediaElements.delete(el);
        continue;
      }
      hasPlayback = true;
      if (el.readyState < 2 || video || !meetsMinimumDimensions(el)) continue;

      if (el.tagName === 'VIDEO' && el.videoWidth > 0) {
        video = el;
      } else if (!fallback) {
        fallback = el;
      }
    }

    if (hasPlayback) startPolling();
    else stopPolling();
    return video || fallback;
  }

  function tick() {
    if (!settingsReady) return;
    if (hudDismissed) {
      if (hudContainer) hudContainer.hidden = true;
      if (infoButton) infoButton.hidden = true;
      stopPolling();
      return;
    }

    let playingEl = findPlayingMedia();

    if (!playingEl && activeMedia && activeMedia.isConnected) {
      playingEl = activeMedia;
    }

    if (!playingEl) {
      mediaResizeObserver.disconnect();
      activeMedia = null;
      if (hudContainer) hudContainer.hidden = true;
      if (infoButton) infoButton.hidden = true;
      return;
    }

    const source = playingEl.currentSrc || playingEl.src || "";
    if (activeMedia !== playingEl || activeSource !== source) {
      activeSource = source;
      expanded = false;
      dbg('Switched activeMedia to:', {
        tag: playingEl.tagName,
        src: playingEl.currentSrc || playingEl.src,
        res: `${playingEl.videoWidth}x${playingEl.videoHeight}`,
        isConnected: playingEl.isConnected
      });
      if (activeMedia !== playingEl) {
        mediaResizeObserver.disconnect();
        if (playingEl.isConnected) mediaResizeObserver.observe(playingEl);
      }
      activeMedia = playingEl;
      lastFrameCount = 0;
      lastTimestamp = 0;
      currentFps = 0;
    }

    if (!meetsMinimumDimensions(activeMedia)) {
      if (hudContainer) hudContainer.hidden = true;
      if (infoButton) infoButton.hidden = true;
      lastTimestamp = 0;
      currentFps = 0;
      return;
    }

    if (!ensureHUD() || !ui) return;
    closeButton.title = settings.showInfoButton ? 'Collapse to info button' : 'Hide HUD until page reload';
    closeButton.setAttribute('aria-label', closeButton.title);
    infoButton.hidden = !settings.showInfoButton || expanded;
    if (!infoButton.hidden) {
      hudContainer.hidden = true;
      lastTimestamp = 0;
      currentFps = 0;
      updateHUDPosition(activeMedia);
      return;
    }

    const isVideo = activeMedia.tagName === 'VIDEO' && activeMedia.videoWidth > 0;
    const now = performance.now();
    const rate = activeMedia.playbackRate > 0 ? activeMedia.playbackRate : 1;

    if (activeMedia.paused || activeMedia.ended) {
      currentFps = 0;
      lastTimestamp = 0;
    } else if (isVideo && typeof activeMedia.getVideoPlaybackQuality === 'function') {
      const quality = activeMedia.getVideoPlaybackQuality();
      const totalFrames = quality.totalVideoFrames;
      const elapsed = now - lastTimestamp;

      if (lastTimestamp > 0 && elapsed >= 450) {
        const frameDelta = totalFrames - lastFrameCount;
        const presentedFps = Math.max(0, (frameDelta / elapsed) * 1000);
        currentFps = presentedFps / rate;
        lastFrameCount = totalFrames;
        lastTimestamp = now;
      } else if (lastTimestamp === 0) {
        lastFrameCount = totalFrames;
        lastTimestamp = now;
      }
    }

    const activeCodecs = codecBridge.resolveCodecs(activeMedia);
    const container = getContainerHint(activeMedia);
    ui.containerRow.row.hidden = !container;
    ui.containerRow.val.textContent = container || '';

    const vCodecName = activeCodecs.video || 'Unknown';
    const vCodecTooltip = activeCodecs.rawVideo || 'No detailed codec parameters';

    const aCodecName = activeCodecs.audio || 'Unknown';
    const aCodecTooltip = activeCodecs.rawAudio || 'No detailed codec parameters';

    if (isVideo) {
      const quality = activeMedia.getVideoPlaybackQuality ? activeMedia.getVideoPlaybackQuality() : null;
      const dropped = quality ? quality.droppedVideoFrames : 0;
      const rateSuffix = rate !== 1 ? ` @${Number(rate.toFixed(2))}x` : '';

      ui.resRow.row.hidden = false;
      ui.fpsRow.row.hidden = false;
      ui.vcodecRow.row.hidden = false;
      ui.modeRow.row.hidden = true;

      ui.resRow.val.textContent = `${activeMedia.videoWidth} × ${activeMedia.videoHeight}`;
      ui.fpsRow.val.textContent = `${currentFps.toFixed(1)}${rateSuffix} (${dropped} drop)`;
      ui.vcodecRow.val.textContent = vCodecName;
      ui.vcodecRow.val.setAttribute('data-tooltip', vCodecTooltip);
    } else {
      ui.resRow.row.hidden = true;
      ui.fpsRow.row.hidden = true;
      ui.vcodecRow.row.hidden = true;
      ui.modeRow.row.hidden = false;

      ui.modeRow.val.textContent = 'Audio Only';
    }

    ui.acodecRow.val.textContent = aCodecName;
    ui.acodecRow.val.setAttribute('data-tooltip', aCodecTooltip);

    hudContainer.hidden = false;
    updateHUDPosition(activeMedia);
  }

  // Discover existing players once, then rely on playback events and media hooks.
  function discoverExistingMedia() {
    collectMediaElementsOnce(document);
    tick();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', discoverExistingMedia, { once: true });
  } else {
    discoverExistingMedia();
  }

  window.addEventListener('scroll', schedulePositionUpdate, { passive: true, capture: true });
  window.addEventListener('resize', schedulePositionUpdate, { passive: true });

  document.addEventListener('fullscreenchange', () => {
    if (activeMedia) {
      ensureHUD();
      schedulePositionUpdate();
    }
  });
  watchHudSettings(defaults, nextSettings => {
    if (settings.showInfoButton !== nextSettings.showInfoButton) {
      expanded = false;
      hudDismissed = false;
    }
    settings = nextSettings;
    if (hudContainer) applyHudAppearance(hudContainer, settings);
    if (settingsReady && !hudDismissed) {
      tick();
    }
  }).then(() => {
    settingsReady = true;
    tick();
  });
})();
