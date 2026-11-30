"use strict";

const manifest = hudWebExt.getManifest();
const isImage = (manifest.permissions || []).includes("webRequest");
const defaults = { ...hudDefaults, ...(isImage ? imageActivationDefaults : videoActivationDefaults) };
const fields = Object.fromEntries(Object.keys(defaults).map(key => [key, document.getElementById(key)]));
const status = document.getElementById("saveStatus");

document.title = `${manifest.name} Preferences`;
document.getElementById(isImage ? "imageActivation" : "videoActivation").hidden = false;

function updateActivationControls() {
  if (!isImage) return;
  const menuRequired = fields.imageButtonMode.value === "never";
  if (menuRequired) fields.enableContextMenu.checked = true;
  fields.enableContextMenu.disabled = menuRequired;
}

async function initializeOptions() {
  const settings = await readHudSettings(defaults);
  for (const [key, input] of Object.entries(fields)) {
    if (input.type === "checkbox") input.checked = settings[key];
    else input.value = settings[key];

    input.addEventListener("change", async () => {
      if (!input.validity.valid || input.value === "") return;
      const value = input.type === "checkbox" ? input.checked
        : input.type === "number" ? input.valueAsNumber : input.value;
      updateActivationControls();
      try {
        const changes = { [key]: value };
        if (key === "imageButtonMode" && value === "never") changes.enableContextMenu = true;
        await hudWebExt.storageSet(changes);
        status.textContent = "";
      } catch (error) {
        status.textContent = "Could not save preference.";
        console.error(error);
      }
    });
  }
  updateActivationControls();
}

initializeOptions().catch(error => {
  status.textContent = "Could not load preferences.";
  console.error(error);
});
