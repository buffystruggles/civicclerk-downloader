# CivicClerk Download All

Firefox extension (Manifest V3). On any CivicClerk portal meeting page
(`https://<city>.portal.civicclerk.com/event/<id>/...`) it adds a **Download all**
button. Clicking it downloads the meeting's agenda, minutes and every attachment
of every agenda item (not the agenda packet), one at a time, and saves them as a
single zip through a Save As dialog, where you pick the folder.

Files in the zip are flat, numbered in agenda order, and carry the agenda item
number:

```
001 Agenda - City Council Regular Meeting ... Agenda v2.pdf
002 Minutes - City Council Regular Meeting ... Minutes.pdf
003 2.A - ITEM 2A 2026 Council Presentation_.pdf
004 2.B - ITEM 2B Staff Report ....pdf
```

## Files

| File | Role |
|---|---|
| `manifest.json` | Extension manifest: permissions, scripts, Firefox ID. |
| `content.js` | Page script: the button, reads the meeting id, shows progress. |
| `bg.js` | Background script: downloads each file (timeout + retry), builds the zip, opens Save As. |
| `civic.js` | Builds the file list from CivicClerk's API (see the header comment for the endpoints). |
| `zip.js` | Minimal ZIP writer (store only, no compression, no Zip64). |
| `test.js` | Node tests for `zip.js` and `civic.js` (see Tests). Not part of the extension. |
| `.gitignore` | Ignores the built `.xpi` and editor junk. |
| `civicclerk-download-all.xpi` | Packaged build (`manifest.json`, `zip.js`, `civic.js`, `bg.js`, `content.js`); git-ignored, recreate with the command below. |

## Install

- **Temporary:** `about:debugging#/runtime/this-firefox` -> Load Temporary Add-on ->
  pick `manifest.json`. Lasts until Firefox restarts.
- **Permanent:** release Firefox only accepts signed add-ons. Upload the `.xpi` to
  addons.mozilla.org as an *unlisted* add-on and install the signed file you get back.

## Rebuild the xpi

```
python3 -m zipfile -c civicclerk-download-all.xpi manifest.json zip.js civic.js bg.js content.js
```

Bump `version` in `manifest.json` first if the file will be re-signed.

## Tests

```
node test.js                                   # offline: zip round trip, file-list logic with a fake API
node test.js --live                            # also hits the real API (Los Altos Hills, event 4655)
node test.js --live <city> <eventId>           # same for another city, e.g. --live losaltoshillsca 4655
```

Needs Node 18+, no dependencies. The button, the Save As dialog and the
background script only run inside Firefox and are not covered by these tests.

## Notes

- Permissions: `downloads`, plus host access to `*.api.civicclerk.com` and
  `civicclerk.blob.core.windows.net` (where the attachment files live).
- Attachments are fetched from short-lived signed URLs that the API hands out
  with the agenda, so they are always fresh when the button is clicked.
- Skipped: unpublished attachments, and attachments that are links or have no
  file. They are listed on the button when the run finishes.
- Earlier versions stalled around file 84 of 102 in Firefox. 1.3 added a
  keep-alive ping (Firefox may suspend an idle background page) and a 90 s
  timeout with one retry per file, and the stall stopped. The exact cause was
  never isolated. Progress is logged to the add-on console (prefix
  `civicclerk-dl`): `about:debugging` -> Inspect -> Console.
