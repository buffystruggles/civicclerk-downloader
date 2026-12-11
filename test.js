/**
 * test.js - checks for zip.js and civic.js. Run with:  node test.js
 *
 *   node test.js                         offline tests only (no network)
 *   node test.js --live                  also hit the real API (Los Altos Hills, event 4655)
 *   node test.js --live <city> <eventId> same, for another city, e.g. --live losaltoshillsca 4655
 *
 * Needs Node 18+ (built-in fetch, assert, Blob). No dependencies.
 */
"use strict";
const assert = require("assert");
const makeZip = require("./zip.js");
const civicList = require("./civic.js");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (error) {
    console.log(`FAIL ${name}\n     ${error.message}`);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- zip.js

/** Reads a stored-only zip back (via the central directory) and verifies each CRC-32. */
function readZip(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const eocd = buffer.length - 22;
  assert.strictEqual(view.getUint32(eocd, true), 0x06054b50, "end-of-central-directory signature");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    assert.strictEqual(view.getUint32(p, true), 0x02014b50, "central entry signature");
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buffer.subarray(p + 46, p + 46 + nameLength));
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const data = buffer.subarray(dataStart, dataStart + size);
    assert.strictEqual(crc32(data), crc, `CRC of ${name}`);
    entries.push({ name, data });
    p += 46 + nameLength;
  }
  return entries;
}

// ------------------------------------------------------------- civic.js

/** A fake API: returns canned JSON for the two endpoints civicList reads. */
function fakeFetch(event, agenda) {
  return async (url) => {
    const body = url.endsWith("/Events/1") ? event : url.endsWith("/Meetings/9") ? agenda : null;
    return { ok: body !== null, status: body ? 200 : 404, json: async () => body };
  };
}

const API = "https://example.api.civicclerk.com/v1";
const att = (fileName, extra = {}) => ({
  fileName, isPublished: true, isLink: false, sortOrder: 0,
  pdfVersionFullPath: `https://blob.example/${encodeURIComponent(fileName)}.pdf`, ...extra,
});

async function main() {
  await test("zip: round trip keeps names, bytes and CRCs (incl. non-ASCII names)", async () => {
    const files = [
      { name: "001 Agenda.pdf", data: new Uint8Array([37, 80, 68, 70, 0, 255, 1]) },
      { name: "002 ünï – ☃.txt", data: new TextEncoder().encode("hello") },
      { name: "003 empty.bin", data: new Uint8Array(0) },
    ];
    const bytes = new Uint8Array(await makeZip(files).arrayBuffer());
    const back = readZip(bytes);
    assert.deepStrictEqual(back.map((e) => e.name), files.map((f) => f.name));
    back.forEach((e, i) => assert.deepStrictEqual(Buffer.from(e.data), Buffer.from(files[i].data)));
  });

  await test("civic: packet excluded, agenda order kept, nested outline numbers", async () => {
    const event = {
      eventName: "Test Meeting", startDateTime: "2026-11-12T01:00:00Z", agendaId: 9,
      publishedFiles: [
        { type: "Agenda", name: "Agenda v2", fileId: 1 },
        { type: "Agenda Packet", name: "Packet v8", fileId: 2 },
        { type: "Minutes", name: "Minutes", fileId: 3 },
      ],
    };
    const agenda = { items: [
      { agendaObjectItemOutlineNumber: "7.", sortOrder: 2, attachmentsList: [], childItems: [
        { agendaObjectItemOutlineNumber: "C.", sortOrder: 1, attachmentsList: [att("B second", { sortOrder: 2 }), att("A first", { sortOrder: 1 })] },
      ] },
      { agendaObjectItemOutlineNumber: "2.", sortOrder: 1, attachmentsList: [att("Early")] },
    ] };
    const list = await civicList(API, 1, fakeFetch(event, agenda));
    assert.strictEqual(list.date, "2026-11-12");
    assert.deepStrictEqual(list.files.map((f) => f.path), [
      "0 Agenda - Agenda v2",
      "0 Minutes - Minutes",
      "2 - Early",
      "7.C - A first",
      "7.C - B second",
    ]);
    assert.ok(!list.files.some((f) => /packet/i.test(f.path)), "no packet");
    assert.ok(list.files[0].url.includes("GetMeetingFileStream(fileId=1,"), "published files use the stream endpoint");
  });

  await test("civic: skips links, missing files and unpublished; falls back to PDF/A", async () => {
    const event = { eventName: "T", startDateTime: "2026-01-01T00:00:00Z", agendaId: 9, publishedFiles: [] };
    const agenda = { items: [{ agendaObjectItemOutlineNumber: "1.", attachmentsList: [
      att("link", { isLink: true }),
      att("nofile", { pdfVersionFullPath: "" }),
      att("hidden", { isPublished: false }),
      att("pdfa", { pdfVersionFullPath: "", pdfAVersionFullPath: "https://blob.example/pdfa.pdf" }),
    ] }] };
    const list = await civicList(API, 1, fakeFetch(event, agenda));
    assert.deepStrictEqual(list.skipped, ["1: link", "1: nofile"]);
    assert.deepStrictEqual(list.files.map((f) => f.path), ["1 - pdfa"]);
    assert.strictEqual(list.files[0].url, "https://blob.example/pdfa.pdf");
  });

  await test("civic: file names lose HTML and illegal characters", async () => {
    const event = { eventName: "T", startDateTime: "", agendaId: 9, publishedFiles: [] };
    const agenda = { items: [{ agendaObjectItemOutlineNumber: "1.", attachmentsList: [att('<b>Q&amp;A</b>: "plan"/draft?')] }] };
    const list = await civicList(API, 1, fakeFetch(event, agenda));
    assert.strictEqual(list.files[0].path, "1 - Q&A plan draft");
  });

  await test("civic: an item without a number gives just the attachment name", async () => {
    const event = { eventName: "T", startDateTime: "", agendaId: 9, publishedFiles: [] };
    const agenda = { items: [{ agendaObjectItemOutlineNumber: "", attachmentsList: [att("Loose file")] }] };
    const list = await civicList(API, 1, fakeFetch(event, agenda));
    assert.strictEqual(list.files[0].path, "Loose file");
  });

  await test("civic: an HTTP error names the failing endpoint", async () => {
    await assert.rejects(civicList(API, 404, fakeFetch({}, {})), /HTTP 404 for \/Events\/404/);
  });

  // ---------------------------------------------------- live (opt-in)
  const args = process.argv.slice(2);
  if (args[0] === "--live") {
    const city = args[1] || "losaltoshillsca";
    const eventId = args[2] || "4655";
    await test(`live: ${city} event ${eventId} lists files and the first one downloads as a PDF`, async () => {
      const list = await civicList(`https://${city}.api.civicclerk.com/v1`, eventId, (u) => fetch(u));
      assert.ok(list.files.length > 0, "found files");
      // Names can repeat (same title twice in one item); bg.js adds " (2)" when saving.
      const repeats = list.files.length - new Set(list.files.map((f) => f.path)).size;
      console.log(`     ${list.name} (${list.date}): ${list.files.length} files, ${list.skipped.length} skipped, ${repeats} repeated names`);
      const response = await fetch(list.files[0].url);
      const head = Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString();
      assert.ok(response.ok && head === "%PDF-", `first file is a PDF (got HTTP ${response.status}, "${head}")`);
    });
  }

  console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
}

main();
