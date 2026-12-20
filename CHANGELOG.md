# Changelog

## 0.1.0

Zip SHA-256: `62105b7606aa912aa5b1bdad9f35ef89d91a2a8331d84e6f8b1d7cc514f7d226`
(`geolibre-cad-0.1.0.zip` from `npm run package:geolibre`).

### Added

- Measured CAD drawing inside GeoLibre Desktop (`LINE`, `PLINE`, `ARC`, `CIRCLE`, `RECTANG`,
  `HATCH`, `TEXT`, `MATCHPROP`, `MOVE`, `COPY`, `ROTATE`, `SCALE`, `MIRROR`, `OFFSET`, `TRIM`,
  `EXTEND`, `FILLET`, `CHAMFER`, `JOIN`, `EXPLODE`, `UNION`, `SUBTRACT`, `INTERSECT`, dimensions,
  and inquiry commands) with object snaps, ortho, polar tracking, and direct-distance entry.
- CAD layers synced to GeoLibre's Layers panel and saved with the project, plus locked, snappable
  survey DXF import and copy-in / copy-out with GeoLibre vector layers.
- DXF export preserving true CAD entities, lineweights, linetypes, `HATCH` patterns, per-feature
  map colours, invisible metadata attributes, and exact site-boundary clipping in true coordinates
  or relative to a base point and rotation.
- 3D output for extruded buildings (closed polyface meshes), 3D polylines, 3D points (defaulting
  to DXF `POINT` when every point carries Z), 3D contour `TEXT` labels, a "Height from field"
  option for lifting 2D layers, and unified OpenTopography terrain mesh export (open surface or
  watertight solid plinth, automatically tiled below DXF's 32,767-record limit).
- Companion raster and basemap export (PNG, JPEG, or WebP with world files, plus combined image
  export), with automatic Globe-to-Mercator switching during capture and restoration afterwards.
