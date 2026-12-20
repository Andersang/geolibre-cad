# Desktop QA checklist

Run this in GeoLibre Desktop 3.14.0 (`~/Applications/GeoLibre.Desktop_3.14.0_amd64.AppImage`)
before tagging a release. Record each outcome in the Results table at the end. Everything below is
done in the GeoLibre CAD panel unless it says otherwise. "Tick" means the checkbox at the start of a
row in the Layers or Images section.

## Fixtures

Use the Singapore fixtures in `tests/fixtures/layers/` (`parcels.geojson`, `roads.geojson`,
`trees.geojson`) and `tests/fixtures/qa/` (`qa-aerial.tif`, a 64x64 EPSG:4326 GeoTIFF with a yellow
marker in its north-west corner, and `qa-labels.geojson`). Rebuild the QA set with
`../.tools/pyenv/bin/python tests/fixtures/qa/make_qa_fixtures.py`. The probe fixtures (KML, CSV, a
second GeoTIFF) live in the probe worktree at
`/home/andersang/Server/GeolibrePlugins/geolibre-cad-export-probe/tests/fixtures/probe/`; use them
there, they are not copied here.

You need a DXF viewer (LibreCAD or QCAD, or ODA File Converter), and optionally Rhino.

## Setup

1. Disconnect the network.
2. In this repo run `npm run install:geolibre`. It builds the plugin and copies it into GeoLibre's
   plugin folder. Start GeoLibre Desktop, open Manage Plugins and enable GeoLibre CAD.
3. Load `parcels`, `roads`, `trees` and `qa-labels` (Add Data, or drag the files onto the map) and
   `qa-aerial.tif`. Then draw sketches with the GeoEditor tools:
   - Polygon: pick the polygon tool, click four corners over the parcels, double-click to finish.
   - Text marker: pick the text marker tool, click the map, type `Hello` and confirm.
     A layer named "Sketches" appears in the layer list.
4. Switch to the flat 2D Web Mercator map (not the globe). Open the panel from the toolbar menu
   "CAD" → "Open CAD panel", or, if there is no right sidebar, with the "CAD" button on
   the map.
5. Exports save through GeoLibre's save dialog. Pick a folder you can find (for example
   `~/Downloads`). To open a result: `unzip ~/Downloads/site_<date>.zip -d /tmp/qa-out`. Files are
   `<name>.dxf`, `<name>.cad-origin.json`, `<name>.prj`, `README.txt` and `images/`; `<name>` is the
   "Name" field in "Files in zip" (default `site`).

To list attributes in a DXF with the repo's Python env (change the path as needed):

```bash
../.tools/pyenv/bin/python -c "import ezdxf,sys; d=ezdxf.readfile(sys.argv[1]); [print(i.dxf.layer, i.dxf.name, {a.dxf.tag:a.dxf.text for a in i.attribs}) for i in d.modelspace().query('INSERT') if i.attribs]" /tmp/qa-out/site.dxf
```

## Checklist

### Panel and layers

1. The panel opens from the toolbar menu "CAD" → "Open CAD panel" (or the "CAD" button).
   The Layers section lists parcels, roads, trees, qa-labels and Sketches. A layer type that cannot
   be exported is greyed with a reason. The Images section lists `qa-aerial` and Basemap.
2. In Layers, on `qa-labels` set Label to `name`; on `trees` tick Metadata. Both settings stay set
   after you close and reopen the panel.

### Boundaries

For items 3-7 use the same layers every time: tick parcels, roads, trees, qa-labels and `qa-aerial`
(in Images), untick the rest, leave base point None (item 8 sets the CRS to EPSG:3414; other items may use Auto-UTM), and press Export…
after setting Site > Boundary as below. Open the DXF in the viewer and check the vectors sit on the
image (the yellow marker of `qa-aerial` is at the north-west corner, nothing mirrored) and that
clipping follows the boundary.

3. Boundary: "Extent of ticked layers".
4. Boundary: "Current view". Zoom the map to part of the parcels first.
5. Boundary: "Selected polygon". First select one parcel on the map with GeoLibre's select tool
   (click the parcel so it highlights). Also tick Basemap in Images: the selection highlight must
   not appear in `images/basemap.png` (or the image's file name).
6. Boundary: "Sketch polygon". Uses the polygon drawn in Setup 3, so the Sketches layer must exist.
7. Boundary: "Paper frame", Paper A3, Scale 1:500, Orientation landscape. Then set the frame
   Rotation ° to 20 and Base point to "Site centre", and press "Use frame rotation": the base
   point Rotation ° becomes -20, the dashed frame stays where it was on the map, and in the DXF
   the rectangle on layer `SHEET` is square to the X and Y axes.

### Coordinates

8. In Coordinates set CRS to "EPSG:3414 SVY21 / Singapore TM" (not Auto-UTM, which gives UTM 48N
   values near E 370,000 / N 143,000), Units m, Base point None, and Boundary "Extent of ticked
   layers". Open the DXF: values are in the tens of thousands of metres, not degrees. Expect easting
   about 29,800 to 31,100 and northing about 30,200 to 31,500 (SVY21, EPSG:3414, computed from the
   fixtures). The CRS list offers no EPSG:4326; choosing "EPSG:3857" shows the warning "Web
   Mercator distorts scale: about 1.00× at this latitude…" (near the equator the factor is 1.00).
9. Set Base point to "Site centre". This sets the point from the site extent and enables the
   Rotation ° field; enter 30 there. Export. The drawing is rotated 30 degrees counter-clockwise
   and the base point is at (0,0); the 00_REFERENCE crosshair is at the origin. ("Site bottom-left"
   behaves the same way.)
10. Base point None again, Units mm. The drawing is 1000 times larger than in item 8 and the DXF's
    `$INSUNITS` is millimetres (in the viewer's drawing units, or in Python:
    `ezdxf.readfile(path).header['$INSUNITS']` is 4).
11. After an export with Site centre and rotation 30, unzip it and press Load origin… in
    Coordinates, choosing its `<name>.cad-origin.json`. CRS, units and base point are set from the
    file; export again and the geometry is identical.

### Content

12. Tick `trees` with Metadata on, export, unzip, and run the ezdxf one-liner above. Each tree
    INSERT lists attributes, including `GL_ID`.
13. Tick `qa-labels` with Label `name`, export, and open the DXF. `Gate A`, `Pump house` and `Café`
    are TEXT entities on layer `qa-labels-TEXT` (or the layer's CAD name plus `-TEXT`), upright.
14. Optional, Rhino: import the DXF and record whether block attributes arrive as Attribute User
    Text on the block instance.

### Runtime confirmations (host facts not yet seen on a real GeoLibre)

15. (F5) Tick only `qa-aerial` in Images (untick vectors), set Site > Boundary to "Current view"
    and zoom the map so `qa-aerial` fills the view ("Extent of ticked layers" needs a ticked vector
    layer for images). Export, unzip and open `images/*.png` in an image viewer. It shows the
    gradient with the yellow corner, not a blank or black image.
16. (F6) In Images, open the Format list on `qa-aerial`. Note which of PNG, JPEG and WebP are
    enabled, and whether the Lossless option shows for WebP.
17. (F7) In Images, tick Basemap, set Format PNG and m/px to 0.1, with Boundary "Extent of ticked
    layers" and parcels ticked. The size line shows the pixel size and estimated MB; it should say
    more than 50 MB. The row asks for confirmation as the image exceeds 10,000 px; tick "Export
    anyway". Export: the save dialog opens and the file saves (check its size with `ls -l`). If
    the estimate is under 50 MB, lower m/px (for example 0.05).
18. (F2/F3) In GeoLibre's Style panel for `parcels`, set a clearly non-default fill and stroke
    colour (for example orange fill, blue stroke). Export parcels and open the DXF. In the viewer's
    layer list, the layer colour of parcels matches the stroke on the map and the colour of
    `parcels-FILL` (the hatch layer) matches the fill (for example in LibreCAD the layer's colour
    swatch; in Python `ezdxf` the layer's `dxf.color` / `true_color`). Labels: item 13 shows the
    TEXT.
19. Tick Sketches, with the polygon and the `Hello` text marker from Setup 3. Export and open the
    DXF: the polygon is on the Sketches CAD layer and `Hello` appears as TEXT.

### Clean-up

20. After any export, the map's camera and layer visibility are as before the export.
21. Deactivate GeoLibre CAD in Manage Plugins: the panel, the "CAD" menu and the "CAD" button
    are gone, the CAD layers leave the Layers panel and the map is unchanged.

### Drawing

For items 22-43 open the CAD panel on the Draw tab, with the flat 2D map.

22. Set Drawing CRS to "EPSG:3414 SVY21 / Singapore TM" and draw a LINE (click a point, type
    `@20<30`, Enter, Enter), a CIRCLE and a few objects on a second layer made in the layer
    manager. In GeoLibre's Layers panel the CAD layers appear in a group "CAD", one layer per CAD
    layer.
23. In the Layers panel hide and show a CAD layer, move it above and below a data layer, and
    change its opacity: the map follows each change, and the layer manager's on / off follows
    hide and show.
24. Open GeoLibre's Style panel on a CAD layer: it shows only generic controls (visibility,
    order, opacity, zoom range, remove), no colour or line style.
25. Save the project, close GeoLibre, start it again and reopen the project: the drawing, its
    layers and the survey (item 31) come back unchanged.
26. Remove a CAD layer other than `0` in the Layers panel: it disappears from the drawing and the
    layer manager; Ctrl+Z in the CAD panel brings it back.
27. Start a CAD command (LINE), then turn on GeoLibre's own sketch editor (Geo Editor) and click
    the map. Expected: the CAD command ends with "Turn off GeoLibre's Geo Editor tool to draw."
    and the click goes to the sketch editor only; with the sketch editor on, starting a CAD tool
    is refused with the same message. Note what actually happens, and whether a click ever
    reaches both.
28. Globe. (a) Draw a LINE, then switch to the 3D globe (Cesium) renderer: GeoLibre turns
    GeoLibre CAD off, so the CAD panel, the "CAD" menu and the CAD layers go away. Switch back to
    the MapLibre map: the plugin is on again and the LINE is back. (b) Switch to the map's globe
    projection (the globe button on the MapLibre map) and zoom to the site: drawing works. Draw a
    LINE from a click with typed `@12.5<30`, Enter, Enter; start LINE again and click near its end:
    it snaps to the endpoint (Endpoint in the status line); the CAD layers render in place, on
    the same spot as in the flat map. Switch back to the flat map.
29. Set a layer's linetype to Dashed and another's to Center in the layer manager. At drawing
    scale 1:100 and 1:500 (Export tab, Site) the lines show the right dash pattern on the map
    (dashes and gaps in the pattern's proportions, centre lines long-short), and a TEXT of height
    2.5 looks the right size against the drawing's dimensions: the capital letters are about as
    tall as the text height (a 0.7 cap-height factor), at both scales.
30. Undo keys. With focus in the CAD panel, Ctrl+Z undoes the last drawing change and Ctrl+Y and
    Ctrl+Shift+Z redo it; with focus on the map and no GeoLibre map tool active the same keys act
    on the drawing. While a command runs nothing happens. In a text box of the panel Ctrl+Z
    undoes the typing only. Then make a change in GeoLibre (for example add or remove a data
    layer) while the drawing has nothing to undo (a fresh project with an empty drawing): Ctrl+Z
    runs GeoLibre's own undo and the layer change is undone.
31. Import a real survey DXF (Survey → Import DXF…), named in the dialog, with its file CRS and
    placement. It appears in the Layers panel as "Survey reference: <name>", its layers can be
    turned on and off in the Survey section, and LINE snaps to its endpoints. A file in another
    CRS than the drawing is marked "(curves approximated by segments)". An older DXF saved in ANSI
    with non-ASCII text is refused with "Save it as DXF R2007 or later". Start LINE and click near
    a corner of a parcel from `parcels.geojson`: the point snaps to the corner (Endpoint in the
    status line); hide `parcels` in the Layers panel, start LINE again: it no longer snaps there.
    While the survey is loaded the Drawing CRS list is greyed with "Remove the survey to change
    the coordinate system." Hide "Survey reference: <name>" in the Layers panel and start LINE
    near a survey endpoint: it no longer snaps there; show it again and it does.
32. Copy features into drawing from a GeoLibre layer, and Copy to GeoLibre layer from the
    drawing: the copies appear on the current CAD layer and as a new GeoLibre layer.
33. Export with the drawing ticked, Export CRS equal to the drawing CRS: in the DXF the lines,
    arcs, circles and dimensions are true entities with the drawn lengths and radii.
34. Export: GeoLibre's save dialog offers the file type "Zip archive" (`*.zip`), and Save
    settings… offers "JSON" (`*.json`), not "BIN (\*.bin)".
35. Basemap and map CRS. Open a saved project with a drawing (or start one and turn GeoLibre CAD
    on), draw two LINEs without saving, then switch GeoLibre's basemap to another style, and
    after that change the map's CRS (projection) and back. After each switch the drawing still
    shows both LINEs and Ctrl+Z in the CAD panel undoes the last one. Then open another project
    with a drawing: its drawing replaces the current one.
36. Opening a project during a command. Start LINE, click two points (one segment shows), select
    an object first with SELECT if you like, then open another saved project from GeoLibre's
    File menu while LINE still runs. The command ends; the opened project's drawing shows no
    segment from the old one, nothing is selected or highlighted, and Ctrl+Z has nothing of the
    old project to undo. Separately: LINE with three points then Esc keeps both segments, and
    one Ctrl+Z removes them together.
37. Click to select and Delete. With the CAD panel open and no command running, click a drawn
    LINE and a PLINE (Shift+click for the second): both highlight and Properties says "2 objects
    selected."; no GeoLibre popup opens. Press Delete: both go, and one Ctrl+Z brings both back.
    A click on empty map clears the selection. With Identify on, a click on a drawn line opens
    Identify as usual and selects nothing; with the CAD panel closed, clicks select nothing.
    Also note: (a) with GeoLibre's Measure tool and then its COGO tool active, does a click on a
    drawn line select it (expected, harmless: only the selection changes, nothing is drawn)?
    (b) does Shift+click add and remove objects without the map zooming to a box?
38. Layer 1 and hidden layer 0. Start a new project with an empty drawing and open the CAD
    panel: the layer manager and the "CAD" group of the Layers panel list "Layer 1" only, and it
    is current; layer `0` is not shown. Draw a LINE: it lies on Layer 1. Rename Layer 1 to
    `A-WALL`, export the drawing, and open the DXF: the LINE is on layer `A-WALL`, there is no
    "Layer 1", and an (empty) layer `0` exists. Try deleting the only layer: "A drawing needs at
    least one layer." Reopen an older saved drawing that had its LINEs on `0`: they stay on `0`,
    `0` is shown, and the current layer is Layer 1.
39. AREA. Draw four LINEs forming a rectangle (not a polyline), run AREA, press Enter (Object)
    and click one line: "Area a, perimeter p" with the right values. Repeat with two LINEs and an
    ARC closing a D shape, and with a gap left in one corner ("The objects do not form a closed
    shape."). Draw two rooms sharing a wall as separate lines and pick an outer wall: the "Several
    objects meet at one corner…" message. Run AREA again and click corners: the prompt shows the
    running area from the third point, and Enter ends it; Enter after two points says "Pick at
    least three points."
40. Project CRS. In a project whose map CRS is EPSG:3414 (SVY21), with an empty drawing, open the
    CAD panel: the drawing CRS list proposes EPSG:3414. Repeat with a UTM CRS (proposed), with
    EPSG:3857 and with a geographic CRS (neither is taken; the proposal is the export's CRS, UTM
    or EPSG:3414). Change the map CRS while the drawing is empty: the proposal follows. Draw
    something, then change the map CRS: the drawing CRS stays. Import a survey: the file CRS
    defaults to the same proposal.
41. Map colours. Style a layer Graduated (or Categorized) in GeoLibre, tick it for export, and
    export with "Map colours" on: open the DXF in AutoCAD or BricsCAD and compare outlines,
    hatches and markers with the map; each feature has its map colour (true colour). Export
    with the tick off: every feature has the layer colour. A layer with one fixed colour shows
    no "Map colours" tick.
42. 3D buildings. Add a buildings layer GeoLibre shows extruded (fill-extrusion) with a
    data-driven height, and export with "3D" on. Open the DXF in AutoCAD or BricsCAD (3D
    orbit, shaded view) and in Rhino (DXF import): a closed solid-looking mesh per building on
    `<layer>-3D` with walls, roof and floor at the right height and in the building's map colour,
    the 2D footprints still on the layer. In Rhino check that the meshes are closed and the
    normals face outwards. Untick "3D": no `-3D` layer. A building with height not above its base
    is skipped and the export notes say so.
43. Panel fields and dropdowns (open bug, not reproduced). Sometimes in GeoLibre Desktop a text
    field cannot be typed in, or a dropdown does not open. When it happens, note: which control
    (name, layer name, a select, the command line); whether it was right after opening the panel
    or after some action (which); whether other controls still work; whether the control's own
    colour or focus ring changes when clicked; and whether resizing or collapsing and reopening
    the right panel makes it work again. Also try Tab to the control and type.
44. Image export in GeoLibre Desktop (Linux). With the basemap on, tick Basemap in Images
    (JPEG, 0.5 m/px) and `qa-aerial`, boundary "Current view", and export once the map has
    finished loading. Open `images/basemap.jpg` and the `qa-aerial` image: both show the map
    (streets, the aerial gradient), not a plain white or blank image. If an image is missing
    and the export notes say "The Basemap image came out empty and was left out. Wait for the
    map to finish loading and export again.", the DXF must still be in the zip; note the basemap
    in use and whether a second export after waiting includes the image.

## Results

Pending: run by the user in GeoLibre Desktop 3.14.0.

| Item                                                         | Result | Notes |
| ------------------------------------------------------------ | ------ | ----- |
| 1. Panel lists layers, greys unsupported types               |        |       |
| 2. Label field and metadata settings                         |        |       |
| 3. Boundary: extent of ticked layers                         |        |       |
| 4. Boundary: current view                                    |        |       |
| 5. Boundary: selected polygon                                |        |       |
| 6. Boundary: sketch polygon                                  |        |       |
| 7. Boundary: paper frame                                     |        |       |
| 8. CRS EPSG:3414, base point none: true SVY21 coordinates    |        |       |
| 9. Base point and rotation                                   |        |       |
| 10. Units mm                                                 |        |       |
| 11. Load origin reproduces the export                        |        |       |
| 12. Metadata attributes (ezdxf)                              |        |       |
| 13. Labels as TEXT                                           |        |       |
| 14. Rhino attribute user text (optional)                     |        |       |
| 15. (F5) Raster export non-blank                             |        |       |
| 16. (F6) Image formats offered on desktop                    |        |       |
| 17. (F7) Large export saves through the dialog               |        |       |
| 18. (F2/F3) CAD colours match the map; labels arrive as TEXT |        |       |
| 19. Sketches and text markers export as CAD text             |        |       |
| 20. Map state unchanged after export                         |        |       |
| 21. Deactivate removes panel and menu                        |        |       |
| 22. CAD layers in the "CAD" group                            |        |       |
| 23. Hide, show, reorder and opacity of CAD layers            |        |       |
| 24. Style panel shows generic controls only                  |        |       |
| 25. Save and reopen restores the drawing                     |        |       |
| 26. Removing a CAD layer removes it from the drawing         |        |       |
| 27. CAD command and sketch editor (note behaviour)           |        |       |
| 28. Cesium turns CAD off, drawing returns; globe projection  |        |       |
| 29. Dash patterns and text size at 1:100 and 1:500           |        |       |
| 30. Undo keys, GeoLibre's own undo when the drawing is empty |        |       |
| 31. Survey DXF import; snapping to survey and GeoLibre layers |        |       |
| 32. Copy into and out of the drawing                         |        |       |
| 33. Drawing exported as exact entities                       |        |       |
| 34. Save dialog offers .zip / .json                          |        |       |
| 35. Basemap / map CRS switch keeps drawing and undo          |        |       |
| 36. Project opened during a command; Esc keeps LINE segments |        |       |
| 37. Click to select and Delete; no popup; Identify unaffected |        |       |
| 38. Layer 1, hidden layer 0, renamed layer exports            |        |       |
| 39. AREA by points and by chains of lines and arcs            |        |       |
| 40. Drawing CRS proposed from the project CRS                 |        |       |
| 41. Map colours: graduated layer's colours in the DXF         |        |       |
| 42. 3D buildings as meshes in AutoCAD, BricsCAD and Rhino     |        |       |
| 43. Panel fields and dropdowns (open bug; note details)       |        |       |
| 44. Image export on Linux desktop shows the map, not white    |        |       |
