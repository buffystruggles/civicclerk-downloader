/**
 * content.js - runs on every *.portal.civicclerk.com page.
 *
 * Adds a floating "Download all" button. On click it reads the meeting number
 * from the address (/event/<number>/...), hands the work to the background
 * script (bg.js) over a port, and shows the progress messages it sends back
 * as the button's text.
 *
 * The portal is a single-page app and its address changes without reloads, so
 * the meeting number is read at click time rather than when the page loads.
 */
(function () {
  "use strict";

  // Only the top-level page; skip any embedded frames.
  if (window.top !== window) return;

  const IDLE_LABEL = "Download all";
  const RESET_AFTER_OK_MS = 5000;
  const RESET_AFTER_ERROR_MS = 8000; // longer, so the error can be read

  const button = document.createElement("button");
  button.id = "cc-download-all";
  button.textContent = IDLE_LABEL;
  button.style.cssText = [
    "position:fixed",
    "right:16px",
    "bottom:16px",
    "z-index:2147483647", // above the portal's own layers
    "padding:10px 16px",
    "background:#1a56a0",
    "color:#fff",
    "border:0",
    "border-radius:6px",
    "font:600 14px sans-serif",
    "cursor:pointer",
    "box-shadow:0 2px 8px rgba(0,0,0,.35)",
  ].join(";");

  let busy = false; // true while a download run is in progress

  /** Puts the label back after `delayMs`, unless a new run has started. */
  function resetLabelLater(delayMs) {
    setTimeout(() => {
      if (!busy) button.textContent = IDLE_LABEL;
    }, delayMs);
  }

  button.onclick = () => {
    if (busy) return;

    const match = /\/event\/(\d+)/.exec(location.pathname);
    if (!match) {
      button.textContent = "Open a meeting first";
      resetLabelLater(2500);
      return;
    }

    busy = true;
    button.style.opacity = "0.8";

    const port = browser.runtime.connect();
    port.onMessage.addListener((update) => {
      button.textContent = update.text;
      if (update.done) {
        busy = false;
        button.style.opacity = "1";
        resetLabelLater(update.error ? RESET_AFTER_ERROR_MS : RESET_AFTER_OK_MS);
        port.disconnect();
      }
    });
    port.postMessage({ type: "download", host: location.hostname, eventId: match[1] });
  };

  document.documentElement.appendChild(button);
})();
