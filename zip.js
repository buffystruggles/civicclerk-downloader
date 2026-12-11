/**
 * zip.js - minimal ZIP writer.
 *
 * Exposes one function, makeZip(files) -> Blob.
 *
 * Entries are written with the "store" method (no compression). That is
 * deliberate: the files are PDFs, which are already compressed, so deflating
 * them would cost time and save almost nothing.
 *
 * Limits: no Zip64, so the archive and every entry must stay under 4 GB.
 * File names are written as UTF-8 (general-purpose flag bit 11).
 *
 * Layout of the archive:
 *   [local header + name + data] x N      one block per file
 *   [central directory entry + name] x N  the index at the end of the file
 *   [end-of-central-directory record]     points at the index
 */
var makeZip = (function () {
  "use strict";

  // CRC-32 lookup table (standard polynomial 0xEDB88320).
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[n] = c >>> 0;
  }

  /** CRC-32 checksum of a Uint8Array. */
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /** Converts a Date to the 16-bit DOS [time, date] pair that ZIP stores. */
  function dosTimeDate(d) {
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return [time & 0xffff, date & 0xffff];
  }

  const utf8 = new TextEncoder();

  // Signatures and flags from the ZIP specification (APPNOTE.txt).
  const LOCAL_HEADER = 0x04034b50;
  const CENTRAL_HEADER = 0x02014b50;
  const END_OF_CENTRAL_DIR = 0x06054b50;
  const VERSION_NEEDED = 20; // 2.0
  const FLAG_UTF8_NAMES = 0x0800;
  const METHOD_STORE = 0;

  /**
   * @param {{name: string, data: Uint8Array}[]} files  entries, in archive order
   * @returns {Blob} the finished archive (application/zip)
   */
  return function makeZip(files) {
    const body = []; // local headers, names and file data
    const central = []; // central directory entries and names
    let offset = 0; // running byte offset of the next local header
    const [dosTime, dosDate] = dosTimeDate(new Date());

    for (const file of files) {
      const name = utf8.encode(file.name);
      const crc = crc32(file.data);
      const size = file.data.length;

      // Local file header (30 bytes), followed by the name and the data.
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, LOCAL_HEADER, true);
      local.setUint16(4, VERSION_NEEDED, true);
      local.setUint16(6, FLAG_UTF8_NAMES, true);
      local.setUint16(8, METHOD_STORE, true);
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, size, true); // compressed size (== size when stored)
      local.setUint32(22, size, true); // uncompressed size
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true); // no extra field
      body.push(local.buffer, name, file.data);

      // Central directory entry (46 bytes), followed by the name.
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, CENTRAL_HEADER, true);
      entry.setUint16(4, VERSION_NEEDED, true); // version made by
      entry.setUint16(6, VERSION_NEEDED, true); // version needed
      entry.setUint16(8, FLAG_UTF8_NAMES, true);
      entry.setUint16(10, METHOD_STORE, true);
      entry.setUint16(12, dosTime, true);
      entry.setUint16(14, dosDate, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, size, true);
      entry.setUint32(24, size, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true); // where this file's local header starts
      central.push(entry.buffer, name);

      offset += 30 + name.length + size;
    }

    const centralSize = central.reduce((sum, part) => sum + (part.byteLength ?? part.length), 0);

    // End-of-central-directory record (22 bytes).
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, END_OF_CENTRAL_DIR, true);
    end.setUint16(8, files.length, true); // entries on this disk
    end.setUint16(10, files.length, true); // entries in total
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true); // where the central directory starts

    return new Blob([...body, ...central, end.buffer], { type: "application/zip" });
  };
})();

// Lets the Node test scripts load this file; harmless in the browser.
if (typeof module !== "undefined") module.exports = makeZip;
