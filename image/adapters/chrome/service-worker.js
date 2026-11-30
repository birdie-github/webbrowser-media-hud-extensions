"use strict";

importScripts("shared/webext.js", "shared/settings.js", "image-probe.js", "background-core.js");

let currentSettings = { ...DEFAULT_SETTINGS };
let lastMenuEnabled = null;

chrome.webRequest.onHeadersReceived.addListener(
  recordResponseHeaders,
  { urls: ["<all_urls>"], types: ["image"] },
  ["responseHeaders"]
);

function removeAllMenus() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

async function syncContextMenu() {
  const enabled = Boolean(currentSettings.enableContextMenu);
  if (lastMenuEnabled === enabled) return;
  lastMenuEnabled = enabled;

  await removeAllMenus();
  if (enabled) {
    chrome.contextMenus.create(
      {
        id: MENU_ID,
        title: "Show Image Info HUD",
        contexts: ["all"]
      },
      () => void chrome.runtime.lastError
    );
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!currentSettings.enableContextMenu || info.menuItemId !== MENU_ID || !tab || !tab.id) return;
  chrome.tabs.sendMessage(
    tab.id,
    { type: "OPEN_HUD_FROM_CONTEXT" },
    { frameId: info.frameId || 0 },
    () => void chrome.runtime.lastError
  );
});

hudWebExt.onMessage(handleImageMetadataRequest);

watchHudSettings(DEFAULT_SETTINGS, settings => {
  currentSettings = settings;
  syncContextMenu();
});
