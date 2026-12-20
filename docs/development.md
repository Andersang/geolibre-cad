# Developing GeoLibre CAD

How the plugin is built, tested and packaged, and how the code is laid out. For using the
plugin see the [user guide](user-guide.md); for what GeoLibre offers plugins see
[design/geolibre-host-notes.md](design/geolibre-host-notes.md).

## Setup

```bash
npm install
npx playwright install chromium webkit    # for the end-to-end tests
pip install ezdxf==1.4.5 pyproj            # for the round-trip and end-to-end checks
```

The Python checks use `../.tools/pyenv/bin/python` (relative to the repo); set `GCE_PYTHON` to use
another interpreter. Set it too when running the tests from a copy of the repo elsewhere.

## Commands

| Command                     | What it does                                                          |
| --------------------------- | --------------------------------------------------------------------- |
| `npm run typecheck`         | TypeScript, strict, with unused locals and parameters as errors       |
| `npm run lint`              | ESLint, no warnings allowed                                           |
| `npm run format:check`      | Prettier                                                              |
| `npm test`                  | Unit tests (Vitest, jsdom for the UI)                                 |
| `npm run test:roundtrip`    | Writes DXF files and reads them back with ezdxf (Python)              |
| `npm run test:e2e`          | Chromium (and WebKit for export) with real MapLibre: draw, reload, export, import (Python) |
| `npm run build`             | Builds `geolibre-plugin/dist/index.js`                                |
| `npm run package:geolibre`  | Builds and writes `geolibre-plugin/geolibre-cad-<version>.zip`        |
| `npm run install:geolibre`  | Builds and copies the plugin into GeoLibre Desktop's plugins folder   |
| `npm run serve:geolibre`    | Serves `geolibre-plugin/` over HTTP (port 8000) to load it from a URL |
| `npm run registry:entry`    | Prints the GeoLibre plugin-registry entry for a published zip URL     |

`install:geolibre` copies to `<app-data>/org.geolibre.desktop/plugins/geolibre-cad`
(`~/.local/share/...` on Linux, `~/Library/Application Support/...` on macOS, `%APPDATA%` on
Windows), replacing an older copy. Pass a folder, or set `GEOLIBRE_PLUGINS_DIR`, to install
elsewhere; `--web <geolibre-repo-root>` installs into a GeoLibre source checkout. Restart
GeoLibre afterwards.

The end-to-end harness serves `examples/e2e/` with Vite and loads the plugin against a stub of
the GeoLibre app (`examples/e2e/main.ts`). It allows file access only inside the repo, so run it
from a real checkout, not through a symlinked `node_modules`.

## Packaging and releases

`package:geolibre` builds the bundle and zips `plugin.json`, `dist/index.js`, `LICENSE` and
`THIRD_PARTY_LICENSES.txt` (the notices of every bundled library, generated from
`node_modules`). The zip is reproducible: record its SHA-256 in `CHANGELOG.md`. The hash only
matches when `node_modules` is a real directory, because the bundle's comments carry module
paths. The build fails if it would bundle a library GeoLibre already provides
(`scripts/forbid-bundled-host-libraries.mjs`).

`.github/workflows/ci.yml` runs every check above on each push and pull request.
`release-plugin.yml` runs when a GitHub release is published: it builds the zip, attaches it to
the release and writes the registry entry. Tag releases with the plugin version.

## Layout

The code is in three layers. `core` knows nothing about GeoLibre or the DOM, `host` talks to
GeoLibre and MapLibre, and `ui` builds the panel.

```
src/geolibre.ts            Plugin entry: activation, project state, panel and menu wiring
src/lib/geolibre/          Types of GeoLibre's plugin API
src/core/                  Pure logic, fully unit-tested
  crs/                     Bundled EPSG catalogue, proj4 projectors, local frame (base point)
  draw/                    The drawing
    types.ts, model.ts     Entities, layers, dimension style; immutable model edits
    store.ts               Undo / redo store; every change is one labelled step
    serialize.ts           Project-state JSON, read leniently object by object
    finite.ts              Refuses non-finite coordinates on the way into the store
    geom/                  Exact segments and arcs, intersections, offsets, ring checks
    ops/                   Move, copy, offset, trim, extend, fillet, chamfer, booleans
    dim/                   Dimension measurement and display
    snap/                  Snap index and snap rules
    input/parse.ts         Typed coordinates and options
    convert/               GeoJSON features to and from drawing entities
  import/                  DXF reading, block exploding, text codes, placement
  scene/                   Builds the CAD scene from map layers and the drawing
  clip/, geom/, boundary/  Site boundary, clipping and buffers
  dxf/                     DXF writer
  raster/, package/        Image placement, world files, zip and README.txt
  cad/                     Colours, lineweights, CAD-safe layer names
src/host/                  GeoLibre side of the export: layers, styles, image capture, save
  draw/                    GeoLibre side of the drawing
    layers.ts              Registers each CAD layer as a GeoLibre native layer
    layer-style.ts         MapLibre styles for CAD layers
    project-state.ts       Saving and restoring the drawing with the project
    controller.ts          Runs commands: map input, prompts, snaps, ortho, polar
    overlay.ts             Rubber band, snap marker and highlight on the map
    map-interaction.ts     Takes and gives back MapLibre's mouse handlers
    selection.ts           Selection, picking and window selection
    pick-first.ts          Selecting by clicking the map while no command runs
    geolibre-snap.ts       Snap targets from GeoLibre's vector layers
    import.ts, copy.ts     Survey import and reload; copying in and out
    commands/              One file per command
src/ui/                    Panel: tabs, Export sections (sections/), Draw tab (draw/)
```

## Conventions

- Code follows PEP 8 / PEP 257 strictness in TypeScript: TSDoc on every export, plain names,
  one responsibility per file, no dead code. `noUnusedLocals` and the linter enforce part of it.
- Geometry is exact where it can be: arcs carry exact end points, offsets of closed shapes are
  mitred, and tolerances live in `core/draw/geom/eps.ts` (1e-6 m).
- Every change to the drawing goes through `DrawingStore.apply` with an undo label. User
  messages are thrown as `DrawOpError` and shown on the command line or in the panel.
- Text from files, layers and the user is set with `textContent`, never `innerHTML`.
- Tests are written first. Unit tests live under `tests/` mirroring `src/`; `tests/roundtrip/`
  checks DXF output with ezdxf; `e2e/` drives the real panel in Chromium.

## Design documents

- [design/0.1-export-design.md](design/0.1-export-design.md): the DXF export (0.1).
- [design/0.2-cad-design.md](design/0.2-cad-design.md): the CAD drawing (0.2).
- [design/geolibre-host-notes.md](design/geolibre-host-notes.md): what GeoLibre does for plugins.
- [qa.md](qa.md): the desktop checklist to run before a release.
