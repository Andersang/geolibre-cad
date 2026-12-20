# GeoLibre CAD

A [GeoLibre Desktop](https://github.com/opengeos/GeoLibre) plugin for measured CAD drawing on the map and DXF export. Draw lines, arcs, circles, polylines, text, and dimensions in a projected coordinate system, snap to a survey DXF or your GeoLibre layers, and export the drawing with your map layers to a zip. The zip contains a DXF for AutoCAD, BricsCAD, QCAD, and Rhino, plus images with world files so raster layers drop into place.

## What it does

- Draws with CAD commands (`LINE`, `PLINE`, `ARC`, `CIRCLE`, `RECTANG`, `HATCH`, `MATCHPROP`, `OFFSET`, `TRIM`, `FILLET`, booleans, dimensions, and more) from map clicks or typed coordinates and direct-distance entry, with object snaps, ortho, and polar tracking.
- Stores the drawing as GeoLibre layers in a "CAD" group (one per CAD layer), saved with the project.
- Imports a survey DXF as a locked, snappable reference. You can copy survey objects or GeoLibre features into the drawing, or push drawing objects out to a GeoLibre layer.
- Exports data files, WFS layers, and Geo Editor sketches one CAD layer per GeoLibre layer. Points become `POINT`s or marker blocks, lines and polygons become polylines (with optional hatches), and labels become `TEXT`. Your drawing goes into the same DXF as `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`, `HATCH`, `TEXT`, and `DIMENSION` entities. Layers with `fill-pattern` styles export as matching DXF `HATCH` patterns (`ANSI31`, `ANSI37`, `NET`, `LINE`, `DOTS`). Each feature can optionally be wrapped in a block carrying its attributes.
- Keeps map colours on Categorized, Graduated, and rule-based styles. With "Map colours" ticked (the default), outlines, hatches, and markers get the map colour as a DXF true colour plus the nearest AutoCAD colour index.
- Exports 3D buildings. For layers extruded in 3D, leaving "3D" ticked adds each building as a closed polyface mesh on a `<layer>-3D` layer from its base to its height, alongside the 2D footprint. Roofs and floors keep their holes without extra triangulation lines.
- Exports 3D terrain and contours. Layers with Z values export as 3D polylines, 3D points (defaulting to `POINT` entities when every point has Z), and 3D `TEXT` labels. A "Height from field" picker lifts 2D layers to an elevation attribute. OpenTopography terrain mesh layers export into the same DXF as open surfaces or watertight solid plinths, tiled under DXF's 32,767-record polyface limit.
- Captures `cog`, `raster`, `wms`, `wmts`, `xyz`, `image`, and `mbtiles` layers and style basemaps (split per source when there are 2+ sources) as PNG, JPEG, or WebP images with world files, plus a `Combined image` bar when combining ticked images. If the map is in Globe projection, capture temporarily switches to flat Web Mercator and restores Globe afterwards.
- Exports in true coordinates (such as SVY21) or shifted so a chosen base point sits at `(0,0)`, with optional rotation. Works offline and can clip to a site boundary.

## Install

From the release zip: download `geolibre-cad-0.1.0.zip`. In GeoLibre, open **Manage Plugins**, choose **Install from file**, and enable **GeoLibre CAD**.

From source: run `npm install`, then `npm run install:geolibre`. That builds the plugin and copies it into GeoLibre Desktop's plugins folder. Restart GeoLibre and enable **GeoLibre CAD** in Manage Plugins.

Requires GeoLibre Desktop 3.14 or later on the MapLibre map.

## Quick start

1. Open the panel from the toolbar menu: **CAD → Open CAD panel**.
2. On the **Draw** tab, check the drawing CRS (for example `EPSG:3414` SVY21).
3. Run `PLINE`, click a start point, then enter `@12,0`, `@0,8`, `@-12,0`, and `C` (pressing Enter after each). That draws a 12 m × 8 m rectangle.
4. On the **Export** tab, tick **Drawing**, click **Export**, and open the DXF in your CAD program.

The [user guide](docs/user-guide.md) continues this example and covers every command, input format, snap mode, and export setting.

## Docs

- [User guide](docs/user-guide.md): drawing, survey import, copying, exporting, messages, and limits.
- [Desktop QA checklist](docs/qa.md): manual checks to run in GeoLibre Desktop before a release.
- [Developing](docs/development.md): building, testing, packaging, and repo layout.
- [Changelog](CHANGELOG.md).
- Design notes: [0.1 export](docs/design/0.1-export-design.md), [0.2 CAD drawing](docs/design/0.2-cad-design.md), and [GeoLibre host notes](docs/design/geolibre-host-notes.md).

## Current limits

- DXF only; no Rhino `.3dm` or DWG.
- Projected coordinate systems in metres only.
- GeoLibre turns the plugin off when using the 3D globe (Cesium) renderer; the drawing comes back on the MapLibre map.
- Survey DXF files must be ASCII, and DXF R2007 or later if they contain non-ASCII text.

See the [user guide](docs/user-guide.md#limits) for the full list.

## Contributing

Issues and pull requests are welcome. For GeoLibre conventions and setup, see the [GeoLibre README](https://github.com/opengeos/GeoLibre#readme) and the [GeoLibre contributing guide](https://geolibre.app/contributing/).

For plugin-specific setup and test commands, see [Developing](docs/development.md).

## Disclaimer

This repository was built with the aid of Google Antigravity, with human guidance and testing.

## License

Copyright (C) 2026 Anders Ang

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed WITHOUT ANY WARRANTY; see the full text in [`LICENSE`](LICENSE).

Bundled libraries use permissive licences (MIT, ISC, 0BSD, and the Unlicense): `@flatten-js/core`, `@tarikjabiri/dxf`, `dxf-parser`, `earcut`, `fflate`, `polygon-clipping`, `proj4`, `rbush`, and their dependencies. Their notices ship in `THIRD_PARTY_LICENSES.txt` inside the plugin zip. For commercial licensing outside the AGPL, contact the copyright holder.
