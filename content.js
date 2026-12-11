/**
 * content.js - runs on every *.portal.civicclerk.com page.
 *
 * Adds a small "Download all [Files] [Zip]" panel:
 *   Files  each file saved, with no dialog, into a folder named after the
 *          meeting in Firefox's download folder;
 *   Zip    one zip, saved through a Save As dialog.
 * On click it reads the meeting number from the address (/event/<number>/...),
 * hands the work to the background script (bg.js) over a port, and shows the
 * progress messages it sends back in the panel in place of the two choices.
 *
 * Where it goes: at the bottom of the portal's left-hand strip of tabs
 * (Meeting Overview / Media / Files / Share), which is empty below the tabs.
 * The panel is not inserted into that strip, because the portal redraws its
 * own elements and could drop it; it stays our own fixed element laid over the
 * strip's empty bottom. If the strip is missing (another page) or the window
 * is too short or narrow (the portal then turns the strip into a bar along the
 * bottom of the window), it sits in the bottom-right corner instead, above
 * that bar. This is rechecked every second, since
 * the portal is a single-page app.
 *
 * The meeting number is read at click time for the same reason.
 */
(function () {
  "use strict";

  // Only the top-level page; skip any embedded frames.
  if (window.top !== window) return;

  const IDLE_LABEL = "Download all";
  const RESET_AFTER_OK_MS = 5000;
  const RESET_AFTER_ERROR_MS = 8000; // longer, so the error can be read
  const PLACE_EVERY_MS = 1000;
  const MARGIN = 16;
  const DOCKED_ROOM = 120; // height the docked panel needs, status text included
  const BLUE = "#1a56a0";

  const panel = document.createElement("div");
  panel.id = "cc-download-all";

  const label = document.createElement("span");
  label.textContent = IDLE_LABEL;

  let busy = false; // true while a download run is in progress
  let docked = null; // true: in the left strip; false: bottom-right corner
  let fullText = ""; // last status from bg.js; shortened when docked

  /** Status text for the panel: the full message, or a short one in the narrow strip. */
  function shortStatus(text) {
    if (!docked) return text;
    let m = /^Downloading (\d+\/\d+)/.exec(text);
    if (m) return m[1];
    m = /^Saved (\d+) files[^;]*(?:; (\d+) problems)?/.exec(text);
    if (m) return `Saved ${m[1]}` + (m[2] ? ` · ${m[2]} problems` : "");
    return text;
  }

  function showStatus(text) {
    fullText = text;
    label.textContent = shortStatus(text);
    panel.title = text; // the whole message on hover
  }

  /** Shows the two choices again (or not) and the idle label. */
  function showIdle(idle) {
    for (const b of panel.querySelectorAll("button")) b.style.display = idle ? "" : "none";
    if (idle) {
      fullText = "";
      label.textContent = IDLE_LABEL;
      panel.title = "";
    }
  }

  /** Back to idle after `delayMs`, unless a new run has started. */
  function resetLater(delayMs) {
    setTimeout(() => {
      if (!busy) showIdle(true);
    }, delayMs);
  }

  /** Makes one choice; `mode` is passed to bg.js ("files" or "zip"). */
  function makeChoice(text, mode, tooltip) {
    const button = document.createElement("button");
    button.id = `cc-download-${mode}`;
    button.textContent = text;
    button.title = tooltip;

    button.onclick = () => {
      if (busy) return;

      const match = /\/event\/(\d+)/.exec(location.pathname);
      if (!match) {
        showIdle(false);
        showStatus("Open a meeting first");
        resetLater(2500);
        return;
      }

      busy = true;
      showIdle(false);
      showStatus("Starting…");

      const port = browser.runtime.connect();
      port.onMessage.addListener((update) => {
        showStatus(update.text);
        if (update.done) {
          busy = false;
          resetLater(update.error ? RESET_AFTER_ERROR_MS : RESET_AFTER_OK_MS);
          port.disconnect();
        }
      });
      port.postMessage({ type: "download", host: location.hostname, eventId: match[1], mode });
    };
    return button;
  }

  const choices = [
    makeChoice("Files", "files", "Save each file into a folder named after the meeting in your download folder"),
    makeChoice("Zip", "zip", "Save one zip; you pick where"),
  ];
  panel.append(label, ...choices);

  /** Applies the docked (left strip) or corner look. */
  function setLook(dock) {
    if (dock === docked) return;
    docked = dock;
    const common = "position:fixed;z-index:2147483647;display:flex;box-sizing:border-box;font:600 14px sans-serif";
    if (dock) {
      // Like the strip's own tabs: no box, grey caption, stacked.
      panel.style.cssText = `${common};flex-direction:column;align-items:center;gap:6px;padding:0 8px;text-align:center;color:rgba(0,0,0,.6);font-size:12px`;
      label.style.cssText = "overflow-wrap:anywhere";
    } else {
      panel.style.cssText = `${common};right:${MARGIN}px;bottom:${MARGIN}px;align-items:center;gap:6px;max-width:440px;padding:6px 6px 6px 14px;background:${BLUE};color:#fff;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.35)`;
      label.style.cssText = "margin-right:4px;overflow-wrap:anywhere";
    }
    for (const b of choices) {
      const display = b.style.display; // keep hidden while busy
      b.style.cssText = dock
        ? `width:100%;padding:5px 0;background:#fff;color:${BLUE};border:1px solid ${BLUE};border-radius:4px;font:600 12px sans-serif;cursor:pointer`
        : `padding:5px 10px;background:#fff;color:${BLUE};border:0;border-radius:4px;font:600 13px sans-serif;cursor:pointer`;
      b.style.display = display;
    }
    if (fullText) label.textContent = shortStatus(fullText);
  }

  /** Docks into the left strip when it is there and has room; else the corner. */
  function place() {
    const lastTab = document.getElementById("ShareMeeting");
    const strip = lastTab && lastTab.closest("nav");
    const stripBox = strip && strip.getBoundingClientRect();
    const tabsBottom = lastTab && lastTab.getBoundingClientRect().bottom;
    const fits = stripBox && stripBox.width > 40 && tabsBottom + MARGIN + DOCKED_ROOM + MARGIN <= window.innerHeight;
    setLook(Boolean(fits));
    if (fits) {
      panel.style.left = `${stripBox.left}px`;
      panel.style.width = `${stripBox.width}px`;
      panel.style.bottom = `${MARGIN}px`;
    } else if (stripBox && stripBox.height > 0 && stripBox.top > window.innerHeight / 2) {
      // In short or narrow windows the portal turns the strip into a bar along
      // the bottom of the window; sit just above it rather than on it.
      panel.style.bottom = `${window.innerHeight - stripBox.top + 8}px`;
    } else {
      panel.style.bottom = `${MARGIN}px`;
    }
  }

  document.documentElement.appendChild(panel);
  place();
  setInterval(place, PLACE_EVERY_MS);
  window.addEventListener("resize", place);
})();
