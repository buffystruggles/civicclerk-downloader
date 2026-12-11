/**
 * bg.js - background script (does the actual work).
 *
 * The page's content script opens a port and sends
 *   { type: "download", host: "<city>.portal.civicclerk.com", eventId: "4655",
 *     mode: "zip" | "files" }
 * This script then:
 *   1. asks civic.js for the list of files (everything except the agenda packet),
 *   2. downloads them one at a time, reporting progress back over the port,
 *   3. mode "zip":   zips them (zip.js) and saves the zip through a Save As
 *                    dialog, where the user picks the folder;
 *      mode "files": saves each file as soon as it arrives, with no dialog, into
 *                    "<date> <meeting name>/" in Firefox's download folder,
 *                    overwriting files left there by an earlier run.
 *
 * It runs here rather than in the page because the extension's host
 * permissions let it fetch the API and the file host without CORS limits.
 *
 * Loaded after zip.js and civic.js (see manifest.json), which define
 * makeZip and civicList.
 */
"use strict";

const FETCH_TIMEOUT_MS = 90 * 1000; // per attempt; each file gets two attempts
const KEEP_ALIVE_MS = 15 * 1000; // see keep-alive note below
const REVOKE_BLOB_AFTER_MS = 10 * 60 * 1000;
const SAVE_TIMEOUT_MS = 60 * 1000; // writing one file to disk, in "files" mode

/**
 * Fetches a URL and reads its whole body, giving up after `timeoutMs`
 * (covering the body read as well, which is where hangs were suspected).
 * One automatic retry. Returns { response, bytes }; throws on failure.
 */
async function fetchWithTimeout(url, timeoutMs) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { response, bytes };
    } catch (error) {
      lastError = controller.signal.aborted ? new Error(`timed out after ${timeoutMs / 1000}s`) : error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/** Picks a file extension from the response's Content-Type, else the fallback. */
function extensionFor(response, fallback) {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (type.includes("pdf")) return ".pdf";
  if (type.includes("png")) return ".png";
  if (type.includes("jpeg")) return ".jpg";
  if (type.includes("word")) return ".docx";
  if (type.includes("sheet") || type.includes("excel")) return ".xlsx";
  return fallback;
}

/**
 * Resolves when download `id` has finished; rejects if Firefox interrupted it
 * or it is still running after `timeoutMs`.
 */
function waitForDownload(id, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (state, error) => {
      browser.downloads.onChanged.removeListener(listener);
      clearTimeout(timer);
      if (state === "complete") resolve();
      else reject(new Error(`save ${error || state}`));
    };
    const listener = (delta) => {
      if (delta.id === id && delta.state && delta.state.current !== "in_progress") {
        finish(delta.state.current, delta.error && delta.error.current);
      }
    };
    browser.downloads.onChanged.addListener(listener);
    timer = setTimeout(() => finish("timed out"), timeoutMs);
    // It may already have finished before the listener was added.
    browser.downloads.search({ id }).then(([item]) => {
      if (item && item.state !== "in_progress") finish(item.state, item.error);
    });
  });
}

/**
 * Saves `bytes` to `filename` (relative to Firefox's download folder; may
 * contain "folder/") without a dialog, replacing any file already there, and
 * waits until it is on disk.
 */
async function saveFile(filename, bytes) {
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    const id = await browser.downloads.download({
      url,
      filename,
      saveAs: false, // never prompt, even if Firefox is set to "Always ask"
      conflictAction: "overwrite", // a second run refreshes the folder
    });
    await waitForDownload(id, SAVE_TIMEOUT_MS);
  } finally {
    URL.revokeObjectURL(url);
  }
}

browser.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener(async (message) => {
    if (message.type !== "download") return;
    const toFolder = message.mode === "files";

    /** Sends a status line to the button; `extra.done` ends the run. */
    const report = (text, extra) => {
      try {
        port.postMessage({ text, ...extra });
      } catch (e) {
        // The tab was closed; keep going so the download still completes.
      }
    };

    try {
      const hostMatch = /^([a-z0-9-]+)\.portal\.civicclerk\.com$/i.exec(message.host);
      if (!hostMatch) throw new Error("not a CivicClerk portal host");
      const api = `https://${hostMatch[1]}.api.civicclerk.com/v1`;

      report("Loading meeting…");
      const meeting = await civicList(api, message.eventId, (url) => fetch(url));
      if (!meeting.files.length) throw new Error("no files found for this meeting");

      // "<date> <meeting name>", used for the zip and for the folder.
      const baseName = `${meeting.date} ${meeting.safe(meeting.name)}`.trim();

      const collected = []; // {name, data} for the zip ("zip" mode only)
      const usedNames = new Set();
      const failed = [];
      let saved = 0;

      // Keep-alive: Firefox may suspend an idle background page after about
      // 30 s, and an in-flight fetch does not seem to count as activity. Any
      // extension API call resets that timer, so make a harmless one often.
      const keepAlive = setInterval(() => browser.runtime.getPlatformInfo(), KEEP_ALIVE_MS);
      try {
        for (let i = 0; i < meeting.files.length; i++) {
          const file = meeting.files[i];
          report(`Downloading ${i + 1}/${meeting.files.length}: ${file.path.slice(0, 40)}`);
          console.log(`civicclerk-dl ${i + 1}/${meeting.files.length} ${file.path}`);

          try {
            const { response, bytes } = await fetchWithTimeout(file.url, FETCH_TIMEOUT_MS);

            // file.path has no extension; add the real one, and make the
            // name unique if two attachments share a title.
            const ext = extensionFor(response, file.ext);
            let name = file.path + ext;
            for (let n = 2; usedNames.has(name); n++) name = `${file.path} (${n})${ext}`;
            usedNames.add(name);

            if (toFolder) await saveFile(`${baseName}/${name}`, bytes);
            else collected.push({ name, data: bytes });
            saved++;
          } catch (error) {
            console.log("civicclerk-dl FAILED", file.path, error.message);
            failed.push(`${file.path}: ${error.message}`);
          }
        }
      } finally {
        clearInterval(keepAlive);
      }
      if (!saved) throw new Error("no file could be downloaded");

      if (!toFolder) {
        report("Building zip…");
        const zipUrl = URL.createObjectURL(makeZip(collected));
        await browser.downloads.download({
          url: zipUrl,
          filename: `${baseName}.zip`,
          saveAs: true, // shows the Save As dialog, where the user picks the folder
        });
        setTimeout(() => URL.revokeObjectURL(zipUrl), REVOKE_BLOB_AFTER_MS);
      }

      const problems = [...failed.map((f) => `failed ${f}`), ...meeting.skipped.map((s) => `no file ${s}`)];
      const where = toFolder ? ` to Downloads/${baseName}` : "";
      const summary = `Saved ${saved} files${where}` + (problems.length ? `; ${problems.length} problems: ${problems.join("; ")}` : "");
      report(summary, { done: true, error: problems.length > 0 });
    } catch (error) {
      report(`Error: ${error.message}`, { done: true, error: true });
    }
  });
});
