/**
 * bg.js - background script (does the actual work).
 *
 * The page's content script opens a port and sends
 *   { type: "download", host: "<city>.portal.civicclerk.com", eventId: "4655" }
 * This script then:
 *   1. asks civic.js for the list of files (everything except the agenda packet),
 *   2. downloads them one at a time, reporting progress back over the port,
 *   3. zips them (zip.js) and saves the zip through a Save As dialog.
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

browser.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener(async (message) => {
    if (message.type !== "download") return;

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

      const collected = []; // {name, data} for the zip
      const usedNames = new Set();
      const failed = [];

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
            collected.push({ name, data: bytes });
          } catch (error) {
            console.log("civicclerk-dl FAILED", file.path, error.message);
            failed.push(`${file.path}: ${error.message}`);
          }
        }
      } finally {
        clearInterval(keepAlive);
      }
      if (!collected.length) throw new Error("no file could be downloaded");

      report("Building zip…");
      const zipUrl = URL.createObjectURL(makeZip(collected));
      await browser.downloads.download({
        url: zipUrl,
        filename: `${meeting.date} ${meeting.safe(meeting.name)}.zip`.trim(),
        saveAs: true, // shows the Save As dialog, where the user picks the folder
      });
      setTimeout(() => URL.revokeObjectURL(zipUrl), REVOKE_BLOB_AFTER_MS);

      const problems = [...failed.map((f) => `failed ${f}`), ...meeting.skipped.map((s) => `no file ${s}`)];
      const summary = `Saved ${collected.length} files` + (problems.length ? `; ${problems.length} problems: ${problems.join("; ")}` : "");
      report(summary, { done: true, error: problems.length > 0 });
    } catch (error) {
      report(`Error: ${error.message}`, { done: true, error: true });
    }
  });
});
