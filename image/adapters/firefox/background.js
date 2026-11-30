"use strict";

let currentSettings = { ...DEFAULT_SETTINGS };

// Passive HTTP Header Capture for exact MIME type & Content-Length
browser.webRequest.onHeadersReceived.addListener(
  recordResponseHeaders,
  { urls: ["<all_urls>"], types: ["image", "imageset"] },
  ["responseHeaders"]
);

// Context Menu Management
let menuCreated = false;

async function syncContextMenu() {
  if (currentSettings.enableContextMenu && !menuCreated) {
    try {
      await browser.menus.removeAll();
      browser.menus.create({
        id: MENU_ID,
        title: "Show Image Info HUD",
        contexts: ["all"]
      });
      menuCreated = true;
    } catch (e) {
      // Ignore duplicate menu errors
    }
  } else if (!currentSettings.enableContextMenu && menuCreated) {
    try {
      await browser.menus.removeAll();
      menuCreated = false;
    } catch (e) {}
  }
}

if (browser.menus && browser.menus.onShown) {
  browser.menus.onShown.addListener(async (info, tab) => {
    if (!currentSettings.enableContextMenu || !menuCreated || !tab || !tab.id) {
      return;
    }

    let qualifies = false;
    try {
      const response = await browser.tabs.sendMessage(
        tab.id,
        {
          type: "CHECK_CONTEXT_TARGET",
          targetElementId: info.targetElementId ?? null
        },
        { frameId: info.frameId || 0 }
      );
      qualifies = Boolean(response && response.qualifies);
    } catch (e) {
      qualifies = false;
    }

    try {
      await browser.menus.update(MENU_ID, {
        visible: qualifies,
        enabled: qualifies
      });
      await browser.menus.refresh();
    } catch (e) {}
  });

  browser.menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID || !tab || !tab.id) return;
    browser.tabs.sendMessage(
      tab.id,
      {
        type: "OPEN_HUD_FROM_CONTEXT",
        targetElementId: info.targetElementId ?? null
      },
      { frameId: info.frameId || 0 }
    ).catch(() => {});
  });
}

hudWebExt.onMessage(handleImageMetadataRequest);

watchHudSettings(DEFAULT_SETTINGS, settings => {
  currentSettings = settings;
  syncContextMenu();
});
