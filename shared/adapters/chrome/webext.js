"use strict";

const hudWebExt = {
  getManifest() {
    return chrome.runtime.getManifest();
  },
  storageGet(keys) {
    return chrome.storage.local.get(keys);
  },
  storageSet(items) {
    return chrome.storage.local.set(items);
  },
  onStorageChanged(listener) {
    chrome.storage.onChanged.addListener(listener);
  },
  sendMessage(message) {
    return chrome.runtime.sendMessage(message);
  },
  onMessage(handler) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const result = handler(message, sender);
      if (result === false || result === undefined) return false;
      if (result && typeof result.then === "function") {
        result.then(sendResponse, () => sendResponse(null));
        return true;
      }
      sendResponse(result);
      return false;
    });
  },
  getShadowRoot(node) {
    if (!node || node.nodeType !== 1) return null;
    if (chrome.dom && typeof chrome.dom.openOrClosedShadowRoot === "function") {
      try {
        return chrome.dom.openOrClosedShadowRoot(node);
      } catch (_) {}
    }
    return node.shadowRoot || null;
  }
};
