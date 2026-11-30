"use strict";

const hudWebExt = {
  getManifest() {
    return browser.runtime.getManifest();
  },
  storageGet(keys) {
    return browser.storage.local.get(keys);
  },
  storageSet(items) {
    return browser.storage.local.set(items);
  },
  onStorageChanged(listener) {
    browser.storage.onChanged.addListener(listener);
  },
  sendMessage(message) {
    return browser.runtime.sendMessage(message);
  },
  onMessage(handler) {
    browser.runtime.onMessage.addListener((message, sender) => handler(message, sender));
  },
  getShadowRoot(node) {
    return node ? (node.openOrClosedShadowRoot || node.shadowRoot || null) : null;
  }
};
