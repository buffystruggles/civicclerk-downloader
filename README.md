# CivicClerk Download All

Firefox extension (Manifest V3). On any CivicClerk portal meeting page
(`https://<city>.portal.civicclerk.com/event/<id>/...`) it adds a small **Download all
[Files] [Zip]** panel at the bottom of the portal's left-hand strip of tabs
(below Meeting Overview / Media / Files / Share), or in the bottom-right corner
when that strip is not there or the window is too small for it. Both choices
download the meeting's agenda, minutes and every attachment of every agenda item
(not the agenda packet, which merges them all into one PDF), one at a time:

- **Zip** saves them as a single zip through a Save As dialog,
  where you pick the folder.
- **Files** saves each file as it arrives, with no dialog, into a
  folder named `<date> <meeting name>` in Firefox's download folder (Settings ->
  General -> Downloads). Running it again for the same meeting overwrites the
  files instead of adding `(1)` copies, so it refreshes the folder. Add-ons can
  only save inside the download folder, which is why there is no folder picker.
  It does not prompt even with "Always ask you where to save files" on.

Files are flat. Each name starts with the agenda item number (the agenda and
minutes start with `0`), so typing the start of a name and pressing Tab narrows
to one item:

```
0 Agenda - City Council Regular Meeting November 12, 2026 Agenda v2.pdf
0 Minutes - City Council Regular Meeting November 12, 2026 530PM Minutes.pdf
2.A - ITEM 2A 2026 Council Presentation_.pdf
2.B - ITEM 2B Attachment 1 EPRC Application Michael C Matter_Redacted.pdf
2.B - ITEM 2B Staff Report Appointment to EPRC Michael Mattter.pdf
```

There is no running number, so a file keeps its name when the city adds or
removes other files, and re-downloading into the folder overwrites it. Inside
an item, files sort by name rather than agenda order (staff reports often land
after their attachments), and items 10 and up sort between 1 and 2 in a plain
listing (`ls -v` sorts them right). Two files with the same name in one item
get ` (2)` added.

## Files

| File | Role |
|---|---|
| `manifest.json` | Extension manifest: permissions, scripts, Firefox ID. |
| `content.js` | Page script: the Files / Zip panel and where it sits, reads the meeting id, shows progress. |
| `bg.js` | Background script: downloads each file (timeout + retry), builds the zip and opens Save As, or saves each file into the meeting folder. |
| `civic.js` | Builds the file list from CivicClerk's API (see the header comment for the endpoints). |
| `zip.js` | Minimal ZIP writer (store only, no compression, no Zip64). |
| `updates.json` | Update list that installed copies check (see Releasing). Not part of the `.xpi`. |
| `test.js` | Node tests for `zip.js` and `civic.js` (see Tests). Not part of the extension. |
| `.gitignore` | Ignores the built `.xpi` and editor junk. |
| `civicclerk-download-all.xpi` | Packaged build (`manifest.json`, `zip.js`, `civic.js`, `bg.js`, `content.js`); git-ignored, recreate with the command below. |

## Install

- **Temporary:** `about:debugging#/runtime/this-firefox` -> Load Temporary Add-on ->
  pick `manifest.json`. Lasts until Firefox restarts.
- **Permanent:** release Firefox only accepts signed add-ons. Upload the `.xpi` to
  addons.mozilla.org as an *unlisted* add-on and install the signed file you get back,
  or install the signed `.xpi` from this repository's GitHub releases.
- **Updates:** from 1.5 on, Firefox checks `updates.json` (about once a day) and
  updates the add-on itself. To check now: `about:addons` -> gear menu -> Check for
  Updates. 1.4 and earlier have to be updated by hand once.

## Releasing

1. Bump `version` in `manifest.json`, rebuild the `.xpi` (below) and have AMO sign
   it (unlisted).
2. Create the GitHub release `v<version>` and attach the signed file, renamed to
   `civicclerk-download-all-<version>.xpi`.
3. Only then, point `updates.json` at the new version and `update_link`, and push to
   `main`. Keep `strict_min_version` there the same as in `manifest.json`.

The `update_url` in the manifest points at `updates.json` on `main`, so moving or
renaming the repository, the branch or that file, or making the repository private,
stops updates for installed copies.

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

Needs Node 18+, no dependencies. The panel, the Save As dialog and the
background script only run inside Firefox and are not covered by these tests.
Version 1.4 was checked by hand in headless Firefox ESR 153 with "Always ask
where to save files" on: Files saved all 102 files of Los Altos
Hills event 4655 without a dialog, and a second run left 102 files (overwritten,
no duplicates).

## Notes

- Permissions: `downloads`, plus host access to `*.api.civicclerk.com` and
  `civicclerk.blob.core.windows.net` (where the attachment files live).
- Attachments are fetched from short-lived signed URLs that the API hands out
  with the agenda, so they are always fresh when a download starts.
- Skipped: unpublished attachments, and attachments that are links or have no
  file. They are listed in the panel when the run finishes (hover for the full text).
- Earlier versions stalled around file 84 of 102 in Firefox. 1.3 added a
  keep-alive ping (Firefox may suspend an idle background page) and a 90 s
  timeout with one retry per file, and the stall stopped. The exact cause was
  never isolated. Progress is logged to the add-on console (prefix
  `civicclerk-dl`): `about:debugging` -> Inspect -> Console.
