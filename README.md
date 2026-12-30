# Menu Builder

Composes the daily dinner menu of Rifugio Monti Pallidi: pick the dishes, see the finished page, print it.
Runs offline, without Word; only translating and updating need the internet. The app itself is in Italian. It is released for macOS (from 10.13 on); the Windows version serves for development.

## Daily use

1. **Menu** opens on today. Use the arrows or click the date to change the day.
2. Click a slot and choose a dish. Search works in Italian, English and German, shows when each dish was last served, and lists the most recent first (or A to Z).
   *Nascondi i piatti serviti da … in poi* leaves out what was served from the chosen date on, up to the menu's date; the app remembers the setting.
3. **Stampa…** saves the menu to the history and prints it. *Word e PDF* exports a file or opens the menu in Word.

A new dish needs its name in all three languages. *Traduci con DeepL* fills in English and German from the Italian, to be checked before saving; what was typed by hand stays.

On 31 December the *Capodanno* menu type is preselected. *Storico* holds all past menus; *Riutilizza* copies one to another day.
The *Etichetta* (label) tells apart several menus on one day. It is added to the file name; it is printed only if a template contains `{label}`.

## Changing the structure (Impostazioni)

- **Tipi di menu** define the sections of a menu, how many dishes each has, and the Word template used.
- **Modelli Word** are normal `.docx` files with fields such as `{date}`. *Modifica in Word* opens one; each save in Word is taken over at once. *Campi disponibili* lists all fields.
- **Portate** group the dishes.
- **Traduzione** takes the key for DeepL. The free plan for developers will do: 1 million characters in all (December 2026), thousands of dishes.
- **Backup** saves everything (dishes, history, menu types, templates, courses; not the key for DeepL) into one file, which can be restored on another computer, Windows or Mac.

The *Universale* template adapts to any structure by itself, so a new menu type can be used without editing Word files.
Past menus keep the text they were saved with, even if a dish is edited later.

## Data

Everything is in one SQLite file, `menu-builder.db`, in the data folder shown under Impostazioni > Backup
(`%APPDATA%\Menu Builder` on Windows, `~/Library/Application Support/Menu Builder` on macOS).
Uninstalling does not delete it. It is filled from `resources/seed` on first start only.
When a new version of the app updates the data, it first keeps a copy there, named `before-update-….menubackup`.

## Development

The app is built with [Tauri](https://tauri.app): a small Rust program for data, files and printing, and a React window shown by the
web view that belongs to the system (WebView2 on Windows, WebKit on macOS). No browser is shipped with it.

Needs Node.js 24 and Rust; on Windows also the Visual Studio C++ build tools, on a Mac the Xcode command line tools.

```
npm install
npm run dev         # run with live reload
npm test            # Word generation
npm run test:rust   # storage
npm run build       # only the program, in src-tauri/target/release
npm run test:e2e    # drives the built Windows app; printing, dialogs and Word are replaced by stand-ins
npm run build:old   # a Windows program with the pages of the Mac version, only for the next line
npm run test:old    # the same checks in a web view that lacks what macOS 10.13 lacks
npm run dist:mac    # dist/: zipped app for Intel Macs from macOS 10.13 on; must run on a Mac, the pipeline does it
```

### What stays out of the repository

The original menus (`docs/samples`) and the past menus (`resources/seed/history.json`) are only on the PC, and git ignores them. **They need a backup of their own.**
With them, the Windows program starts with all past menus and the tests use them. Without them, as in the pipeline, the app starts with the dishes
only, and the tests use the invented menus in `tests/history.json`; the comparison with an original Word file is skipped. `npm run test:e2e` and `test:old` need the past menus.
To bring the history to the Mac, save a backup on Windows and restore it on the Mac.

### Releasing

`.github/workflows/pipeline.yml` tests every push to `main` on Linux. When `package.json` has a version that is not released yet, it also tests the
storage, builds the Mac app, tries it on a Mac and publishes it under *Releases*. If anything fails, nothing is released. So, to release:

```
npm run typecheck && npm test && npm run test:rust && npm run build && npm run test:e2e && npm run build:old && npm run test:old
npm version patch   # or minor; sets the version and commits it
git push
```

The Windows checks in the first line do not run in the pipeline. The Mac part takes about fifteen minutes; ordinary pushes do not use it. It is free while the repository is public.
When GitHub has no Mac free for 15 minutes, the run ends with *The job was not acquired*: open it under *Actions* and choose *Re-run failed jobs*, which asks for the other kind of Mac.

**Before Windows is ever released**, the key for DeepL has to be stored safely there: for now it is a plain file (`translate.rs`), which is only acceptable for development.

### Translations

`src-tauri/src/translate.rs` asks DeepL. It sends the name of the dish and its course, nothing else, and only when the button is pressed. On the Mac the key is in the Keychain
as *Menu Builder (DeepL)*; the window can set it, but not read it. Without a paid certificate, each version is another program to the Keychain, so after an update
macOS may ask for the password at the first translation (*Consenti sempre* settles it until the next update). `MENU_BUILDER_DEEPL` names other addresses, for tests.

### Updates

The Mac app looks for a newer release shortly after it starts and every six hours, and offers it at the top right; *Impostazioni > Versione* looks at once.
On *Aggiorna*, `src-tauri/src/update.rs` downloads the package, saves the data (`before-update-….menubackup` in the data folder), puts the installed app as
`Menu Builder … (versione precedente).zip` into the data folder as well, installs the new one and restarts. If a new version does not start, open that folder
(Finder: *Vai > Vai alla cartella…*, `~/Library/Application Support/Menu Builder`), unzip that file and use the app in it;
should it say that the data are from a newer version, restore the copy of the data. The app has to be in the *Applicazioni* folder.

An update is only accepted when it is signed with the key whose public half is in `tauri.macos.conf.json`. The private half is the secret
`TAURI_SIGNING_PRIVATE_KEY` of the repository and `.tauri/menu-builder.key` in the user folder of the PC. **Keep a copy of it, and never publish it**: whoever has
it can sign updates, and without it installed apps no longer accept any. `tests/mac-update.sh` lets the app update itself on GitHub's Mac.
`"Menu Builder" --check-update` says on the command line whether there is a newer version.

### The Mac version

It has to run on macOS 10.13, whose web view is that of Safari 11 (2018). Therefore:

- `vite build --mode mac` translates the pages for it; `old.ts` and `compat.tsx` replace what it lacks (dialogs, calendar, …), and the
  end of `styles.css` replaces gaps between flexible items. `tools/old-engine.mjs` checks the result.
- `src-tauri/src/mac.rs` makes the PDF, prints it and opens the save window with functions that 10.13 has. `build.rs` links the system
  libraries "weakly", so the app starts although some newer ones are missing. `tools/newer.py` lists everything newer that the app uses.
- GitHub has no Mac with 10.13. `tests/mac.sh` tries the app there on a newer one, with `tests/old-mac.m` loaded into it: that answers like
  10.13.6 and writes down whatever the app uses that 10.13 lacks. It only sees what the test opens, so new versions still need a try on the real Mac.
- The layout is checked in a real web view of that time: the pipeline opens the pages in WebKitGTK 2.20 (`tests/old-view.py`), at several window sizes.
- It can only be built on a Mac, with Xcode 16 at most.

`"Menu Builder" --pdf 2026-12-26 menu.pdf` exports the menu of a day without using the window.
`MENU_BUILDER_DATA` sets another data folder.

The app is not signed with a paid certificate, so its first start on the Mac is a right click on it, then *Open*.

| Path | Content |
| --- | --- |
| `src-tauri/src/store.rs` | database, rules, first-start import, backup |
| `src-tauri/src/translate.rs` | translations by DeepL, and where its key is kept |
| `src-tauri/src/print.rs`, `mac.rs` | printers, printing and PDF on each system |
| `src-tauri/src/main.rs` | window, files, commands the window can call |
| `src/renderer/src` | user interface; `docgen.ts` fills and checks Word templates, `docx.ts` draws the page for preview and print |
| `resources/seed` | dishes, history (only on the PC), templates and menu types the app starts with |
| `tools/import_samples.py` | rebuilds `seed.json` and `history.json` from `docs/samples` |
| `tools/build_corrections.py` | rebuilds `corrections.json`, the spelling fixes for the imported dishes |
| `tools/build_templates.py` | rebuilds the three seed templates |

### How the samples were read

- The date in the file name was used, except where the printed date was later, valid and not used by another file (4 menus),
  and for New Year 2024, which was stored in the 2023 file. Such menus carry a note in the app.
- Dishes not served since 1 January 2025 were imported as archived. They can be found and restored.
- Spelling mistakes in the dishes were corrected afterwards (`resources/seed/corrections.json`). Past menus keep the text they were printed with.
- `MENU.doc`, the à la carte price list, was not imported.
