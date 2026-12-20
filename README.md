# GeoLibre CAD

A GeoLibre Desktop plugin for measured CAD drawing on the map and DXF export. Draw exact lines,
arcs, circles, polylines, text and dimensions in a projected coordinate system, snap to a survey
DXF and to your GeoLibre layers, and export the drawing with your map layers to a zip. The zip
holds a DXF that opens in AutoCAD, BricsCAD, QCAD and Rhino, plus images with world files so
raster layers drop into the CAD drawing in the right place.

## What it does

- Draws with CAD commands (LINE, PLINE, ARC, CIRCLE, RECTANG, HATCH, MATCHPROP, OFFSET, TRIM,
  FILLET, booleans, dimensions and more) from map clicks and a command line that takes exact typed
  coordinates and direct-distance entry, with object snaps, ortho and polar tracking.
- Keeps the drawing as GeoLibre layers in a "CAD" group, one per CAD layer, saved with the
  project.
- Imports a survey DXF as a locked, snappable reference, and copies survey objects or GeoLibre
  features into the drawing, or drawing objects out to a GeoLibre layer.
- Exports vector layers (data files, WFS, Geo Editor sketches) to DXF, one CAD layer per GeoLibre
  layer. Points become POINTs or marker blocks, lines and polygons become polylines (polygons
  can be hatched), and labels become TEXT. The drawing goes into the same DXF as true LINE, ARC,
  CIRCLE, LWPOLYLINE, HATCH, TEXT and DIMENSION entities. Vector layers using `fill-pattern` styles
  export as matching DXF `HATCH` patterns (`ANSI31`, `ANSI37`, `NET`, `LINE`, `DOTS`).
- Optionally turns each feature into a block that carries its attributes.
- Keeps the map colours of Categorized, Graduated and rule-based styles: with "Map colours"
  ticked (the default), each feature's outline, hatch and marker get the colour it has on the map
  as a DXF true colour plus the nearest AutoCAD colour index.
- Exports 3D buildings: when the map extrudes a layer in 3D, "3D" (ticked by default) adds each
  building as a closed polyface mesh on a `<layer>-3D` layer, from its base to its height as the
  map draws them, next to its 2D footprint. Roofs and floors keep their holes and show no
  triangulation lines.
- Exports 3D terrain and contours: layers with Z export as 3D polylines, 3D points (defaulting to
  POINT entities when every point carries Z), and 3D TEXT labels. A "Height from field" picker lifts
  2D layers to an attribute elevation. OpenTopography terrain mesh layers export directly into the
  same DXF as open surfaces or watertight solid plinths (tiled automatically below DXF's
  32,767-record polyface limit).
- Exports raster layers (`cog`, `raster`, `wms`, `wmts`, `xyz`, `image`, `mbtiles`) and style
  basemaps (split per source when 2+ sources exist) as PNG, JPEG or WebP images with a world file
  each, with a dedicated `Combined image` bar when combining ticked images. Automatically switches
  Globe projection to flat Web Mercator during capture and restores Globe afterwards.
- Places everything in one coordinate system, either true coordinates (for example SVY21) or
  shifted so a base point you choose becomes (0,0), with optional rotation.
- Clips to a site boundary, and works fully offline.

## Install

**From the release zip.** Download `geolibre-cad-0.1.0.zip`, then in GeoLibre open Manage
Plugins, choose Install from file and enable GeoLibre CAD.

**From this repository.** Run `npm install`, then `npm run install:geolibre`. It builds the
plugin and copies it into GeoLibre Desktop's plugins folder. Restart GeoLibre and enable
GeoLibre CAD in Manage Plugins.

GeoLibre CAD needs GeoLibre Desktop 3.14 or later and its MapLibre map.

## Quick start

1. Open the panel from the toolbar menu "CAD" → "Open CAD panel".
2. On the Draw tab, check the drawing's coordinate system (for example EPSG:3414 SVY21).
3. Press PLINE, click a point, type `@12,0`, Enter, `@0,8`, Enter, `@-12,0`, Enter, `C`, Enter.
   You have drawn an exact 12 m × 8 m rectangle.
4. On the Export tab, tick "Drawing", press Export and open the DXF in your CAD program.

The [user guide](docs/user-guide.md) continues this example and describes every command, input
form, snap and export setting.

## Documentation

- [User guide](docs/user-guide.md): drawing, survey import, copying, exporting, messages and
  limits.
- [Desktop QA checklist](docs/qa.md): what to check by hand in GeoLibre Desktop before a release.
- [Developing](docs/development.md): building, testing, packaging and the code layout.
- [Changelog](CHANGELOG.md).
- Design: [0.1 export](docs/design/0.1-export-design.md), [0.2 CAD drawing](docs/design/0.2-cad-design.md),
  [GeoLibre host notes](docs/design/geolibre-host-notes.md).

## Main limits

- DXF only; no Rhino `.3dm` or DWG.
- Projected coordinate systems in metres only.
- In GeoLibre's 3D globe (Cesium) renderer GeoLibre turns the plugin off; the drawing comes back
  on the MapLibre map.
- Survey DXF files must be ASCII, and DXF R2007 or later when they contain non-ASCII text.

See the [user guide](docs/user-guide.md#limits) for the full list.

## License

Copyright (C) 2026 Anders Ang

This program is free software: you can redistribute it and/or modify it under the terms of the
GNU Affero General Public License as published by the Free Software Foundation, either version 3
of the License, or (at your option) any later version. It is distributed WITHOUT ANY WARRANTY;
see the full text in [`LICENSE`](LICENSE).

The bundled libraries are under permissive licences (MIT, ISC, 0BSD and the Unlicense):
`@flatten-js/core`, `@tarikjabiri/dxf`, `dxf-parser`, `earcut`, `fflate`, `polygon-clipping`,
`proj4`, `rbush` and their dependencies. Their notices ship in `THIRD_PARTY_LICENSES.txt` in the
plugin zip. For commercial licensing outside the AGPL, contact the copyright holder.
