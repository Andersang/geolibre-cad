# GeoLibre host notes

What GeoLibre Desktop 3.14 does for plugins, read from its source (v3.14.0, commit 09c39a8) and
confirmed while building 0.1 and 0.2. Paths are relative to the GeoLibre repo root.

## Found while building 0.2

- **Project state replay.** After a basemap or map-CRS change, `MapCanvas.restoreAfterStyleLoad`
  bumps `mapReadyGeneration` and `usePluginStateRestore.ts:185` re-applies the store's
  `projectPlugins` to every plugin, including active ones. `projectPlugins` is refreshed only on
  project load, plugin toggle, deep link and renderer swap, not on Save, so the replay hands
  plugins stale state. `applyProjectState(app, state)` carries no project id, path or reason.
  GeoLibre CAD ignores a state identical to the one it last loaded (`src/geolibre.ts`).
- **Renderers.** A plugin that declares no `engines` is MapLibre only: GeoLibre deactivates it in
  the Cesium renderer (`plugin-manager.ts:817-836`), where `getMap()` is null. MapLibre's own
  globe projection keeps `getMap()` non-null; `getMapProjection()` defaults to `"globe"`.
- **Files.** `importTextFile` returns UTF-8 text only and no file name
  (`app-api.ts:961-967`). File dialog options are `description`, `extensions`, `mimeType` and
  `promptName` (`types.ts:540-556`); `title` and `filters` are ignored.
- **Layers.** `onLayersChanged` fires only when the list of layer ids changes
  (`app-api.ts:610-619`), not on visibility or feature edits. `listLayers().visible` is the
  layer's own flag; group membership is not exposed.
- **Undo keys.** GeoLibre's own Ctrl+Z handler
  (`apps/geolibre-desktop/src/hooks/useUndoRedoShortcuts.ts`) listens on `window` in the bubble
  phase, skips events already default-prevented and treats INPUT, TEXTAREA and contenteditable
  as editable.

## Found before building 0.1

Paths below are relative to the GeoLibre repo root (`apps/geolibre-desktop/src` = `app/`, `packages/*/src` as shown). Line numbers are for v3.14.0.

### F1. Layer `type` strings, getLayerFeatures, sketches

`listLayers()` returns `{id,name,type,visible,opacity}` straight from the store (`app/lib/plugin-layer-queries.ts:69-76`); `type` is the store `LayerType` (`packages/core/src/types/constants.ts:65-86`): `geojson raster wms wmts xyz vector-tiles arcgis pmtiles mbtiles zarr lidar gaussian-splat 3d-tiles cog flatgeobuf geoparquet duckdb-query deckgl-viz video image streaming`.

| Source | `type` | Evidence |
|---|---|---|
| GeoJSON, Shapefile, GeoPackage, CSV points, KML (placemarks) | `geojson` | all file loaders return `LoadedLayer`, stored via `addGeoJsonLayer` (`app/hooks/desktop-shell/useLayerImport.ts:229`; `packages/core/src/store/layers-slice.ts:688` `type: "geojson"`). KML ground overlays/models become other layers (`image`/model). |
| WFS | `geojson` (metadata `service:"wfs"`, `sourceKind:"wfs-getfeature"`) | `app/components/layout/add-data/apply-service.ts:329-350`; `app/lib/plugin-wfs-layer.ts:90` |
| GeoEditor sketches | `geojson`, name `"Sketches"`, `metadata.sourceKind="geoeditor-sketches"`, `sourcePath="geoeditor://sketches"` | `packages/plugins/src/plugins/maplibre-geo-editor.ts:85-86,1114` (`store.addGeoJsonLayer(SKETCHES_LAYER_NAME,...)`) |
| GeoTIFF / COG (local or URL) | `cog` | `packages/plugins/src/plugins/raster-layer-sync.ts:312`; `addRasterToMap` -> raster control. (`raster` type is used only by a few other producers, e.g. Earth Engine/STAC.) |
| WMS | `wms` | `app/lib/app-api.ts:501`; Add Data builds a `raster`-sourced layer via `apply-service.ts` (check `createBaseLayer(name, "wms", ...)`) |
| WMTS | `wmts` | `app/lib/app-api.ts:432` |
| XYZ / tile | `xyz` | `app/lib/app-api.ts:422`; `apply-service.ts:buildXyzLayer` |
| Vector tiles (MVT) | `vector-tiles` | e.g. `packages/plugins/src/plugins/maplibre-overture-maps.ts:741`; native local engine `app/lib/native-local-engine.ts:170` (that helper has no callers in v3.14.0) |
| PMTiles | `pmtiles` | `packages/map/src/pmtiles-layer.ts:209` |
| Point clouds | `lidar` (also `gaussian-splat` for splats) | `packages/plugins/src/plugins/components/lidar.ts:837` |
| 3D tiles | `3d-tiles` | `packages/plugins/src/plugins/maplibre-3d-tiles.ts:742` |
| Zarr | `zarr` | `packages/plugins/src/plugins/components/zarr.ts:1782` |

`getLayerFeatures(id)` (`plugin-layer-queries.ts:44-48`): throws `No layer with id "..."` for unknown id; otherwise `structuredClone(layer.geojson?.features ?? [])`. So it returns features only for layers that hold inline `layer.geojson` (type `geojson`, plus `flatgeobuf`/`geoparquet`/`duckdb-query`/`streaming` when they carry inline data); it returns `[]` (never throws) for cog/raster/wms/wmts/xyz/vector-tiles/pmtiles/lidar/3d-tiles/zarr/image.
Caveat (important): file-imported vector layers are added with `deferGeojson: true` (`useLayerImport.ts:232`, `layers-slice.ts:678-703`). When the loader supplied a `datasetId` (GeoArrow batch; always auto-created above `LARGE_VECTOR_FEATURE_THRESHOLD = 50_000` features, `packages/core/src/types/style.ts:666`), `layer.geojson` is left undefined and `getLayerFeatures` returns `[]` even though the layer is drawn (the host itself uses `materializeLayerGeoJson`, `packages/core/src/vector-dataset-store.ts:107`, not exposed to plugins). Safest assumption: treat `[]` on a visible `geojson` layer as "data not available to plugin" and warn; do not assume empty layer.

Sketches: `getDrawnFeatures()` = concatenated features of every layer with `metadata.sourceKind === "geoeditor-sketches"` (`plugin-layer-queries.ts:54-60`). Yes, the Sketches layer is ALSO in `listLayers()` as a normal `geojson` layer named `"Sketches"` (created lazily, only once at least one feature exists; `maplibre-geo-editor.ts:1109`). `listLayers` does not expose metadata, so identify it by name `"Sketches"` (fragile) or de-duplicate by comparing with `getDrawnFeatures()`; to avoid exporting sketches twice, skip a `geojson` layer named "Sketches" when exporting drawn features separately.

### F2. Layer id -> MapLibre ids; basemap vs app layers; visibility

Naming scheme in `packages/map/src/style-layer-ids.ts` (also `layer-sync-tiles.ts`, `layer-sync-vector-render.ts`):
- source: `source-<layerId>` (plus `source-<id>-label|-inverted|-generator`); Mapbox engine uses `geolibre-mapbox-<id>`.
- style layers: every derived id starts with `layer-<layerId>-` (`nativeLayerIdPrefix`, line 26): `-fill`, `-extrusion`, `-line`, `-circle`, `-heatmap`, `-cluster`, `-cluster-count`, `-text`, `-marker`, `-label`, `-inverted-fill`, `-line-decoration`, `-generator-*`, `-raster` (wms/wmts/xyz), `-video`, `-image`, `-vector[-<srcLayer>]-fill|line|circle`, `-mbtiles-...`.
- There is no public lookup function for plugins. The host's own resolver (`packages/plugins/src/plugins/swipe-layer-ids.ts:141-165`, `styleLayerIdsForProjectLayer`) matches: id in `layer.metadata.nativeLayerIds`, OR id startsWith `layer-<id>-`, OR style layer `source === source-<id>` / startsWith `source-<id>-`, OR `geolibre-mapbox-<id>` prefix/source. Plugins can reproduce this against `map.getStyle().layers`, but `metadata` is not in `listLayers`, so external-control layers (`cog`, `pmtiles`, `lidar`, ...) cannot be resolved via metadata from a plugin.
- Control-owned layers (cog under the default WASM engine): the raster control adds a native MapLibre raster layer whose id is the layer id itself (`raster-<8 hex>`) with `metadata.nativeLayerIds=[info.id]`, `externalNativeLayer:true` (`raster-layer-sync.ts:~295-340`). It does NOT follow the `layer-<id>-` prefix.
- Basemap vs app layers: no prefix/metadata marks the basemap. The host defines basemap layers as "every style layer not owned by a synced app layer": not in any layer's candidate native ids, not on any layer's source ids, and not in `NON_BASEMAP_STYLE_LAYER_IDS` (`geolibre-highlight-*`, edge-length layer) (`packages/map/src/map-controller-base.ts:167-199`, `:40-45`). Some internal style layers carry `metadata:{"geolibre:internal":true}` (`layer-sync-vector-render.ts:1039,1054,1079`, generator layers only). Safest plugin rule: basemap = style layers whose id does not start with `layer-`, is not one of the app layers' native ids / sources, and not `geolibre-*`.
- `setLayerVisibility(id, bool)` (`app/lib/plugin-layer-visibility.ts:19-30`) only calls `state.setLayerVisibility` (store). The sync then writes `layout.visibility` to every style layer it creates for that layer (`visibility = layer.visible ? "visible":"none"` is passed into each fill/line/circle/label/marker/raster add, `layer-sync-vector-render.ts:281-309`, `layer-sync-tiles.ts:~100`). So yes, all style layers of the layer toggle, asynchronously on the next sync (a plugin should await a map `idle`/a tick before capturing). Basemap visibility is separate (`applyBasemapVisibility`, `map-controller-layers.ts:1117`).
- `listLayers` order: the store array is bottom-first (`layers-slice.ts:207` "store order: bottom first"; `addLayer` pushes to the end, `:340`). Index 0 = bottom, last = top (new layers land on top). Groups keep members contiguous.
- `addGeoJsonLayer` layer: `type:"geojson"`, `source:{type:"geojson"}`, new uuid v4 id, `visible:true`, `opacity:1`, `metadata` empty unless supplied (`layers-slice.ts:660-710`).

### F3. Label settings / style model

- Style model is `GeoLibreLayer.style: LayerStyle` (`packages/core/src/types/style.ts:380`). Relevant fields: `fillColor`, `fillOpacity`, `strokeColor`, `strokeWidth`, `strokeWidthUnit` (`pixels`|`meters`), `strokeOpacity`, `strokeDash`, `circleRadius`, `textColor`/`textSize`/`textHaloColor`/`textHaloWidth`, `markerEnabled`, `markerShape` (`circle|square|triangle|diamond|star|cross|pin|custom`), `markerColor`, `markerSize`, `markerSvg` (custom SVG / data: URL / http URL), `simpleStyleEnabled` (per-feature `fill`,`stroke`,`stroke-width`,`marker-color`... properties override), `rules` (rule/categorized/graduated per-rule overrides), `pointRenderer` (single/heatmap/cluster), `fillPattern`. Point circles use `fillColor` for `circle-color` and `strokeColor` for the circle outline (`layer-sync-vector-render.ts:1082-1087`, generator layer; main circle layer analogous).
- Labels: `style.labels: LabelStyle` (`style.ts:195-260`): `enabled`, `field`, `expression` (JSON MapLibre expression, overrides `field`), `placement` (`point|line`), `size`, `color`, `haloColor`, `haloWidth`, `anchor`, `offsetX/Y` (em), `rotation`, `maxWidth`, `transform`, `minZoom/maxZoom`. Defaults in `packages/core/src/project-constants.json` (`labels.enabled:false`, size 13, color `#111827`).
- Rendering: yes, a MapLibre `symbol` layer with `text-field`: id `layer-<id>-label` (`labelLayerId`; `layer-sync-labels.ts:400-410,483-486`; `text-field` from `attributeLabelTextField` = parsed `expression` else `["get", field]`-style via `labelFieldTextField`). Line-gap labels use `text-field: ["get","__gl..."]` (`LINE_GAP_TEXT_PROPERTY`) and deduped labels `["get","__geolibre_label"]` on `source-<id>-label`. Geo Editor text sketches are a separate path: Geoman text markers carry text in feature property `__gm_text` (`packages/map/src/label-style.ts:23`) drawn by the `layer-<id>-text` symbol layer (`layer-sync-vector-render.ts:939-955`).
- Reachability from a plugin: NO API returns the style model. `GeoLibreLayerSummary` has only id/name/type/visible/opacity (`packages/plugins/src/types.ts:618-624`); no `getLayerStyle`/`getLayer` exists in the plugin API (types.ts and `docs/plugin-api.md`). Only writers exist (`addGeoJsonLayer` `style` option, `importLayerStyle`). Plugins must read resolved styling from MapLibre via `getMap()` (`types.ts:1455`; null when the globe/Cesium/ArcGIS renderer is primary): `map.getPaintProperty/getLayoutProperty(styleLayerId, ...)` on the layers found per F2 (`fill-color`, `fill-opacity`, `line-color`, `line-width`, `circle-color`, `circle-radius`, `circle-stroke-*`, `text-field`, `text-size`, `text-color`, `icon-image`). Values may be data-driven expressions (rules, simplestyle) rather than literals.

### F4. Where rasters render

- GeoTIFF/COG: `DEFAULT_RASTER_ENGINE = "cog-tiler-wasm"` (`packages/plugins/src/plugins/maplibre-raster.ts:89`, used at `:1525`) for web AND desktop (comment `:77-88`: "feeds a native MapLibre raster source/layer ... do not switch the desktop default back to the GPU engine"). `rendersNativeMapLibreLayer` is true for `cog-tiler-wasm` and `titiler` (`raster-layer-sync.ts:170-172`): these draw a native MapLibre raster style layer (id = raster layer id) on the main MapLibre canvas. Local files on desktop are read through Tauri's asset protocol with range requests (`raster-layer-sync.ts:~275-285`). The alternative user-selectable engine `maplibre-gl-raster` (deck.gl GPU) is interleaved on web (`maplibre-raster.ts:250,1512` `rasterControlInterleaved = !isTauriRuntime()`) but on Tauri uses a non-interleaved `MapboxOverlay` on its own deck.gl canvas (`:1730-1745`, `interleaved:false`), so there is no MapLibre style layer (`metadata.rasterOverlayMode` = `"native"|"interleaved"|"overlaid"`, `raster-layer-sync.ts:~330`; `rasterRenderEngine` in metadata). Mapbox renderer falls back to GPU. Note: layer metadata isn't visible via listLayers; probe with `map.getLayer(layerId)`.
- WMS / WMTS / XYZ: plain MapLibre `raster` source + `raster` style layer `layer-<id>-raster` on the main canvas (`layer-sync-tiles.ts:29-30,52-101`). No deck.gl.
- Zarr/lidar/3D tiles/deck.gl-viz layers are drawn by deck.gl or other controls, not exportable via the MapLibre style layer route.

### F5. Drawing buffer / existing capture

- Main map: `canvasContextAttributes: { preserveDrawingBuffer: true }` (`packages/map/src/map-controller.ts:158-163`, comment says exports rely on it). Mapbox canvas also `preserveDrawingBuffer: true` (`MapboxCanvas.tsx:177`). So `map.getCanvas().toBlob/toDataURL` works after a render without a render-callback.
- Existing capture feature: `MapEngine.captureImage(): Promise<Blob>` (`packages/map/src/map-engine.ts:207`; MapLibre impl `map-controller.ts:735`) -> `captureEngineImage` (`packages/map/src/map-capture.ts:62-90`): polls `getRenderStatus()` until nothing pending for 500 ms (30 s timeout), then `compositeMapCanvas` (`:44-60`): `surface.redraw()`, creates a 2D canvas of the base canvas size, `drawImage()`s every full-viewport (>=90% size) `<canvas>` inside the map container (base MapLibre canvas + the desktop deck.gl overlay canvas, skipping `.geolibre-effects-canvas`) in DOM order, then `toBlob("image/png")`. Used by Print Layout (`app/lib/print-layout-export.ts:221`), per-feature export, the scripting API (`scripting/scriptingApi.ts:873`) and the embed API (`hooks/useEmbedApi.ts:324`). It is NOT in `GeoLibreAppAPI` (no `captureImage`/screenshot method in `packages/plugins/src/types.ts`). A plugin can replicate it with `getMap()`: `map.triggerRepaint()`, wait for `idle`, then composite `map.getCanvas().parentElement.querySelectorAll("canvas")` (needed to include non-interleaved deck.gl canvases). No dedicated "Export map image" menu item was found in en.json under that name; Print Layout is the user-facing export.

### F8. getDrawnFeatures shape

Returns `Feature[]` (deep clones, `structuredClone`) from the Sketches layer's `layer.geojson.features`; the layer collection comes from Geoman `getAllFeatureCollection()` (`maplibre-geo-editor.ts:1075`), so features are standard GeoJSON `Feature` objects (Point/LineString/Polygon, may include circle/rectangle/text marker points). Internal properties are prefixed `__gm_` (`isInternalEditorProperty`, `geo-editor-view-import.ts:626`): `__gm_id`, `__gm_shape` (e.g. `"text_marker"`), `__gm_text` (text of a text marker, `label-style.ts:21-23`), `__gm_height`(massing); a plain `shape`/`height` property may also appear. Text/labels on sketches: for `__gm_shape === "text_marker"` (or `shape === "text_marker"`) points, the text is `properties.__gm_text`; other attributes are user-defined properties. Strip `__gm_*` before writing DXF attributes. Possible non-WGS84/other forms are not expected: GeoJSON is lon/lat.

### Items not fully resolved from source

- Exact `type` for the Add Data "WMS" path is set by `createBaseLayer(name,"wms",...)` in `apply-service.ts` (not re-verified line-by-line; `app-api.ts:501` is `wms`).
- Which loader path gives `datasetId` (hence `getLayerFeatures` -> `[]`) for sub-50k layers: DuckDB-streamed loads attach one; GeoJSON/Shapefile small files do not. Confirm at runtime by comparing the layer's feature count vs `getLayerFeatures().length`.
- The user-facing "Export map image" menu label was not located; capture is via Print Layout + `captureImage`.
