/**
 * civic.js - works out which files to download for one CivicClerk meeting.
 *
 * Exposes civicList(api, eventId, fetchFn).
 *
 * How CivicClerk's public API is laid out (host: <city>.api.civicclerk.com/v1):
 *   Events/<eventId>        the meeting. `publishedFiles` holds only the three
 *                           top-level documents (Agenda, Agenda Packet,
 *                           Minutes); `agendaId` points at the agenda.
 *   Meetings/<agendaId>     the agenda: a tree of items (`items`, each with
 *                           `childItems`), and each item has `attachmentsList`.
 *                           Each attachment carries a short-lived signed URL
 *                           (`pdfVersionFullPath`) on civicclerk.blob.core.windows.net.
 *   Meetings/GetMeetingFileStream(fileId=<n>,plainText=false)
 *                           streams one published file (the top-level documents).
 *
 * The result is a flat list, in agenda order, of everything except the
 * Agenda Packet (which is just the others merged into one huge PDF).
 */
var civicList = (function () {
  "use strict";

  /**
   * Turns arbitrary text into something safe to use in a file name:
   * strips HTML tags (some item titles are pasted HTML), decodes the few
   * entities that show up, removes characters Windows/zip tools dislike,
   * collapses whitespace and truncates.
   */
  function safe(text, maxLength = 120) {
    const cleaned = String(text || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLength);
    return cleaned || "file";
  }

  /** Sorts by the API's `sortOrder` field without mutating the input. */
  const bySortOrder = (list) => (list || []).slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

  /**
   * @param {string} api       e.g. "https://losaltoshillsca.api.civicclerk.com/v1"
   * @param {number|string} eventId  the number after /event/ in the portal URL
   * @param {(url: string) => Promise<Response>} fetchFn  fetch, injectable for tests
   * @returns {Promise<{
   *   name: string,                  meeting name
   *   date: string,                  meeting date, YYYY-MM-DD
   *   files: {path: string, url: string, ext: string}[],  `path` is the
   *                                  file name (no extension), numbered in order
   *   skipped: string[],             attachments that are links or have no file
   *   safe: (text: string, maxLength?: number) => string,
   * }>}
   */
  return async function civicList(api, eventId, fetchFn) {
    const getJson = async (url) => {
      const response = await fetchFn(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${url.replace(api, "")}`);
      }
      return response.json();
    };

    const event = await getJson(`${api}/Events/${eventId}`);
    const files = [];
    const skipped = [];

    // Every file gets a global 3-digit sequence number so the flat zip sorts
    // in agenda order.
    let sequence = 0;
    const nextNumber = () => String(++sequence).padStart(3, "0");

    // 1. Top-level documents (Agenda, Minutes, ...), but not the packet.
    for (const file of event.publishedFiles || []) {
      if (/packet/i.test(file.type)) continue;
      files.push({
        path: `${nextNumber()} ${safe(file.type, 40)} - ${safe(file.name)}`,
        url: `${api}/Meetings/GetMeetingFileStream(fileId=${file.fileId},plainText=false)`,
        ext: ".pdf",
      });
    }

    // 2. Attachments of every agenda item, depth first, in agenda order.
    if (event.agendaId) {
      const agenda = await getJson(`${api}/Meetings/${event.agendaId}`);

      /**
       * @param {object[]} items   sibling agenda items
       * @param {string} prefix    outline number of the parent plus ".", e.g. "7."
       *                           so that child "C." becomes "7.C"
       */
      const walk = (items, prefix) => {
        for (const item of bySortOrder(items)) {
          const number = String(item.agendaObjectItemOutlineNumber || "").replace(/\.$/, "");
          const outline = prefix && number ? `${prefix}${number}` : number || prefix;

          for (const attachment of bySortOrder(item.attachmentsList)) {
            if (attachment.isPublished === false) continue;

            const name = safe(attachment.fileName, 100);
            // Prefer the PDF rendition; fall back to the PDF/A one.
            const url = attachment.pdfVersionFullPath || attachment.pdfAVersionFullPath;
            if (attachment.isLink || !url) {
              skipped.push(`${outline}: ${name}`);
              continue;
            }
            files.push({ path: `${nextNumber()} ${outline} - ${name}`, url, ext: ".pdf" });
          }

          walk(item.childItems, outline ? `${outline}.` : "");
        }
      };
      walk(agenda.items, "");
    }

    return {
      name: event.eventName,
      date: String(event.startDateTime || "").slice(0, 10),
      files,
      skipped,
      safe,
    };
  };
})();

// Lets the Node test scripts load this file; harmless in the browser.
if (typeof module !== "undefined") module.exports = civicList;
