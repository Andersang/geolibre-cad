# GeoLibre CAD user guide

GeoLibre CAD adds measured CAD drawing and DXF export to GeoLibre Desktop. This guide walks
through a first drawing, then describes every part of the panel. For installation see the
[README](../README.md); for the desktop test checklist see [qa.md](qa.md).

Contents:

1. [A first drawing, step by step](#a-first-drawing-step-by-step)
2. [The panel](#the-panel)
3. [Drawing coordinate system](#drawing-coordinate-system)
4. [Commands](#commands)
5. [Typed coordinates](#typed-coordinates)
6. [Snaps, ortho and polar](#snaps-ortho-and-polar)
7. [Layers](#layers)
8. [Selection and properties](#selection-and-properties)
9. [Undo and redo](#undo-and-redo)
10. [Survey import](#survey-import)
11. [Copying between GeoLibre and the drawing](#copying-between-geolibre-and-the-drawing)
12. [Exporting](#exporting)
13. [Saving with the project](#saving-with-the-project)
14. [Messages and what to do](#messages-and-what-to-do)
15. [Limits](#limits)

## A first drawing, step by step

This example draws a 12 m × 8 m building with 200 mm walls in Singapore, dimensions it and
exports it to DXF. It takes about ten minutes.

1. **Open the panel.** In GeoLibre, choose the toolbar menu "CAD" → "Open CAD panel". The panel
   opens on the Draw tab. Zoom the map to your site.
2. **Choose the coordinate system.** At the top of the Draw tab, the drawing CRS list proposes
   the project's CRS when it is a projected CRS in metres, else the CRS the export would use. Pick
   EPSG:3414 (SVY21) for Singapore, or leave the proposal. The first drawing tool you use fixes
   it.
3. **Make a layer.** A new drawing starts on "Layer 1", which is already the current layer. Rename
   it to `A-WALL` (or press "New layer" for another), pick a colour and lineweight, and click
   the layer's "current" radio button. New objects go on the current layer.
4. **Draw the outline.** Press PLINE in the palette (or type `PLINE` on the command line and press
   Enter). Click a corner on the map, then type, pressing Enter after each:

   ```
   @12,0
   @0,8
   @-12,0
   C
   ```

   `@dx,dy` is relative to the last point; `C` closes the polyline.
5. **Offset the walls.** Run OFFSET, type `0.2` and Enter, click the outline, then click inside
   it. Press Enter to end. The inner line is exactly 0.2 m inside, corners mitred.
6. **Dimension it.** Run DIMLINEAR, snap to two corners (the endpoint marker shows when the
   cursor is near), then click where the dimension line goes. The text reads `12.000`.
7. **Check a value.** Run DIST and snap to two corners; the command line shows the distance.
   Run AREA, press Enter for Object and click the outline to see its area and perimeter (or
   click the four corners and press Enter).
8. **Save.** Save the GeoLibre project. The drawing is stored in the project and comes back when
   you reopen it.
9. **Export.** Switch to the Export tab. In Layers, tick "Drawing". In Coordinates, the CRS
   already matches the drawing's; set a base point if you want local coordinates. In "Files in
   zip", name the export and press Export. Open the DXF in your CAD program: the outline is an
   LWPOLYLINE on layer `A-WALL`, the dimension a true DIMENSION reading 12.000.

## The panel

Open it from "CAD" → "Open CAD panel", or, on hosts without a right sidebar, with the "CAD"
button on the map. It has two tabs:

- **Draw:** the drawing CRS, the tool palette, the command line and status, the snap bar, the
  layer manager, the properties of the selection, the survey section and the copy actions.
- **Export:** the DXF and image export of map layers and the drawing (see
  [Exporting](#exporting)).

Drawing works on GeoLibre's MapLibre map, flat or in its globe projection. Typed coordinates go
through the drawing CRS, not the screen, so they stay exact in either. In GeoLibre's 3D globe
(Cesium) renderer GeoLibre turns the plugin off; the drawing comes back when you return to the
MapLibre map (the undo history starts afresh). If the map is not available, drawing controls are
greyed with "Drawing needs the 2D map view."

## Drawing coordinate system

A drawing has one coordinate system. It must be a projected CRS in metres from the list;
geographic CRSs such as EPSG:4326 are not offered.

- **Before it is set**, the list proposes, in this order:
  1. the project's CRS (GeoLibre's map CRS), when it is a projected CRS in metres that this list
     offers. EPSG:3857 (Web Mercator) is never taken from the project, because it distorts
     distances; a project in EPSG:3857 or in degrees falls through to the next rule;
  2. the CRS the export would use: the Export tab's CRS at the site, else UTM at the view centre;
  3. EPSG:3414 SVY21.

  The list follows the project CRS while the drawing has none. The first drawing tool you use
  sets it, as an undoable step "Set drawing CRS". A CRS already set is never changed by the
  project's CRS. The survey import dialog's default file CRS follows the same proposal.
- **Importing a survey** into a drawing without objects sets it to the survey's CRS.
- **Once the drawing has objects** the CRS is fixed ("Fixed: the drawing has objects."), because
  arcs cannot be reprojected exactly. While a survey is loaded it is fixed too: remove the survey
  to change it.

Coordinates are stored as metres in the drawing CRS. Angles are degrees counter-clockwise from
grid east.

**Grid and ground.** Lengths, angles and areas are grid values in the drawing CRS, as in CAD, not
ground distances. In SVY21 the scale factor is 1.0 at the origin and stays within about 10 ppm
(1 mm per 100 m) anywhere in Singapore, so grid and ground agree closely (height above sea level
aside). In UTM zone 48N (EPSG:32648) the scale factor in Singapore is about 0.9998: a grid
distance is about 2 cm per 100 m shorter than the same distance on the ground.

## Commands

Click a tool in the palette, or type its name on the command line and press Enter. The prompt
shows the options in brackets; type an option's capital letters (for example `C` for Close, `3P`
for three points) to choose it. A value in angle brackets is the default that Enter keeps.

**Draw**

| Command | What it does                                                                  | Options                          |
| ------- | ----------------------------------------------------------------------------- | -------------------------------- |
| LINE    | Straight segments, one undo step; Esc keeps the segments drawn                | Undo, Close; Enter ends          |
| PLINE   | Polyline of line and arc segments; Esc keeps the segments drawn               | Arc, Line, Close, Undo; Enter ends |
| ARC     | Through three points, or start, centre and end, or start, end and radius      | Center, Radius                   |
| CIRCLE  | By centre and radius, two points or three points                              | 3P, 2P, Diameter                 |
| RECTANG | Rectangle from two corners                                                    |                                                 |
| HATCH   | Hatch closed shapes or closed loops of lines/arcs with island hole detection  | Solid, ANSI31, ANSI37, Net, Line, Dots          |
| TEXT    | Single-line text: start point, height, rotation, text                         |                                                 |

**Modify**

| Command                    | What it does                                                              | Options                       |
| -------------------------- | ------------------------------------------------------------------------- | ----------------------------- |
| SELECT                     | Click, window (left to right) or crossing (right to left); Shift removes  | Enter keeps the selection     |
| MOVE, COPY                 | Base point, then second point; COPY repeats until Enter or Esc            |                               |
| ROTATE, SCALE              | Base point, then angle or factor                                          |                               |
| MIRROR                     | Two points of the mirror line                                             | Erase source objects? Yes, No |
| OFFSET                     | Parallel copy at a distance or through a point; arcs stay arcs            | Through; Enter ends           |
| TRIM, EXTEND               | Select cutting edges (Enter alone takes every visible object), then pick  | Enter ends                    |
| FILLET                     | Rounds the corner of two objects; radius 0 makes a sharp corner           | Radius                        |
| CHAMFER                    | Cuts the corner of two lines at two distances                             | Distance                      |
| JOIN, EXPLODE, ERASE       | Joins objects end to end, breaks polylines into lines and arcs, deletes   |                               |
| MATCHPROP                  | Copies layer, style and hatch properties from a source to targets         |                               |
| UNION, SUBTRACT, INTERSECT | Booleans of closed polylines and circles; arcs are kept                   |                               |

**Dimension and inquiry**

| Command                            | What it does                                                                    | Options                                   |
| ---------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------- |
| DIMLINEAR, DIMALIGNED              | Two points, or Enter and a picked line, then the dimension line's location      | Horizontal, Vertical, Rotated (DIMLINEAR) |
| DIMANGULAR, DIMRADIUS, DIMDIAMETER | Angle between two lines, radius or diameter of an arc or circle                 |                                           |
| DIST, AREA, ID                     | Distance between two points; area and perimeter of picked corners (Enter ends), or of a closed polyline, circle or closed chain of lines, arcs and open polylines; a point's X, Y | Object (AREA) |

Notes:

- The modify commands act on the selection when there is one, else they ask you to select
  objects. Each finished step is one undo step; OFFSET, TRIM and EXTEND make one step per pick.
- OFFSET, FILLET, CHAMFER and HATCH remember their distance, radius or pattern from one run to the
  next.
- Direct-distance entry works at point prompts across LINE, PLINE, MOVE, COPY, DIST, MIRROR,
  AREA and dimension commands (`DIMLINEAR`, `DIMALIGNED`, `DIMANGULAR`, `DIMRADIUS`,
  `DIMDIAMETER`).
- When OFFSET has to round a corner it cannot mitre (a folded open chain), it says "Some corners
  were rounded (<n>)." Closed shapes are always mitred.
- Inquiry commands add nothing to the drawing; the result stays on the command line.
- **AREA** asks "Specify first corner point or [Object] <Object>" and works in two ways.
  *Points:* click or type corners; from the third the prompt shows the running area and
  perimeter of the closed polygon, and Enter ends it ("Area a, perimeter p"). With fewer than
  three points it says "Pick at least three points." and keeps going. *Object* (the default, so
  press Enter or `O`): click a closed polyline or circle, or a line, arc or open polyline that
  belongs to a closed chain of objects joined end to end (ends within 1 µm); the chain's area
  and perimeter are shown, arcs exactly. Lines drawn twice on the same spot count once, and
  chains run through locked layers (the command only reads). Two messages explain a refusal:
  "The objects do not form a closed shape." when the chain has a gap, and "Several objects meet at
  one corner, so the shape is ambiguous. Use AREA with corner points instead." when more than two
  distinct objects meet at a point (for example two rooms sharing a wall).

**Keys on the command line.** Enter or Space submits (Space types a space in TEXT), Esc cancels
the command, F8 turns ortho on and off, Up and Down step through earlier lines, and Enter on an
empty line repeats the last command.

**The map while a command runs.** Left-button panning, rotation and double-click zoom are off;
drag with the right or middle button to pan, and use the wheel to zoom. Esc gives the map back
its own handling. Drawing is refused while one of GeoLibre's own map tools (Identify, feature
selection, Geo Editor) is active: turn it off first. Opening a project while a command runs ends
the command without adding anything to the opened drawing, and clears the selection.

## Typed coordinates

| You type        | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| `x,y`           | Absolute point                                                           |
| `length<angle`  | Polar from the origin                                                    |
| `@dx,dy`        | Relative to the last point                                               |
| `@length<angle` | Polar from the last point                                                |
| `@`             | The last point                                                           |
| `12.5`          | At a point prompt: that distance from the last point, towards the cursor |
| `<30`           | An angle of 30°, where a prompt asks for an angle (ROTATE, rotated DIMLINEAR) |

Angles are degrees counter-clockwise from east. Typed coordinates are exact: they are never
snapped or constrained.

The comma always separates coordinates and is never a decimal mark: `3,5` is the point x = 3,
y = 5, not the number 3.5. Use a full stop for decimals. Values with a unit suffix, such as
`12m`, are refused. Values that would overflow are refused with "The result has coordinates
that are too large."

## Snaps, ortho and polar

The snap bar turns each object snap on or off: endpoint, midpoint, centre, quadrant,
intersection, perpendicular, tangent and nearest (nearest is off by default). A marker and the
status line show what will be picked. A snap wins over ortho and polar.

Snaps find objects within 10 pixels of the cursor on:

- drawing layers that are on;
- the survey's layers that are on, while the survey reference is shown in GeoLibre's Layers
  panel;
- the vertices and edges of GeoLibre's visible vector layers whose features are in the project
  (GeoJSON, Shapefile, GeoPackage, CSV, KML and similar file layers).

A GeoLibre layer counts by its own visibility, so a visible layer inside a hidden group is still
snapped to. GeoLibre's layers are read when a command starts and when layers are added or
removed; a layer edited during a command is picked up by the next command. When the visible
GeoLibre layers hold more than 200,000 vertices they are not snapped to, and the command line
says "GeoLibre layers are too large to snap to." once, until the layers fit again.

**Ortho** (F8) keeps points horizontal or vertical from the last point. **Polar tracking** (on by
default, every 15°; the increment can be changed) pulls the direction to multiples of the
increment.

## Layers

The layer manager lists the drawing's layers with the current layer, name, colour (AutoCAD
colour index 1–255 or a true colour), linetype, lineweight, on / off and lock.

- A new drawing starts with one layer, "Layer 1", which is current. DXF needs a layer `0`, so the
  drawing keeps one, but it is never the current layer and is hidden, in this list and in
  GeoLibre's Layers panel, while it holds no objects. Objects that are already on `0` (from an
  older drawing) stay there, and `0` is shown while it has any, so you can move or erase them.
  Opening an older drawing whose current layer was `0` adds "Layer 1" and makes it current. If
  the drawing already has a locked "Layer 1", the first unlocked layer becomes current instead.
  Deleting the current layer likewise makes the first unlocked layer current.
- "New layer" adds one; delete asks "Delete layer <name> and its <n> objects?" when the layer
  has objects. Layer `0` cannot be renamed, deleted or made current, and the last other layer
  cannot be deleted ("A drawing needs at least one layer."). Names must be unique.
- Renaming a layer moves its objects with it, as one undo step. The DXF layer takes the new name:
  rename "Layer 1" to `A-WALL` and the export has `A-WALL` and no "Layer 1". Layer `0` is always
  written to the DXF, empty when unused. Empty layers are exported as empty DXF layers.
- Each CAD layer is also a GeoLibre layer in the "CAD" group of the Layers panel. Hide, show,
  reorder, set opacity or remove it there. Removing a CAD layer in the Layers panel removes it
  from the drawing (undo brings it back). Removing layer `0` or the last other layer there is
  refused: the layer is restored in the Layers panel at once.
- Colour, linetype and lineweight are set in the CAD panel only, so the map always matches the
  DXF.

## Selection and properties

**Clicking.** Clicking an object on the map selects it (within 10 pixels) when all of these hold:

- the CAD panel is open;
- no command is running (press Esc first);
- none of GeoLibre's own map tools (Identify, feature selection, Geo Editor) is active.

Shift+click adds an object to the selection or removes it; a click on empty map clears the
selection. The click still reaches GeoLibre as before, so nothing else changes. A modify command
started after that acts on the picked objects. When a GeoLibre map tool is on, clicks are left to
that tool and nothing is selected.

GeoLibre does not tell plugins about its Measure and COGO tools. A click made with one of them
can therefore also select a drawing object; this only changes the selection and draws nothing.

**Delete.** The Delete key erases the selection as one undo step "ERASE". It works with the same
keyboard focus rule as undo and redo (see below): focus in a non-text control of the CAD panel,
or on the map with no GeoLibre map tool active, no command running and something selected.
Backspace does not erase, and Delete typed in a text box of the panel edits the text.

Selecting and Delete need the CAD panel open. Closing the panel clears the selection and its
highlight, so Delete then erases nothing.

SELECT, and clicking the map, pick objects on drawing layers that are on and not locked; the
survey reference is never picked. A drawing layer counts by its own visibility, as in the Layers
panel: a CAD layer inside a hidden group is still selectable while the layer itself is shown.

The Properties section shows the selection's layer, colour, linetype and lineweight, with
"(varies)" when they differ, and read-only length, radius or area. When all selected objects are
hatches, it also shows Pattern, Scale and Angle °. Changing a value is one undo step.

## Undo and redo

Ctrl+Z undoes and Ctrl+Y or Ctrl+Shift+Z redoes a change to the drawing when the keyboard focus
is in the CAD panel, or on the map while no GeoLibre map tool (Identify, feature selection, Geo
Editor) is active, and only when the drawing has something to undo or redo. Otherwise
GeoLibre's own undo runs. Nothing happens while a command runs. Text boxes keep their normal
text undo.

## Survey import

"Import DXF…" in the Survey section reads an ASCII DXF (R12 to R2018) as the drawing's
reference. Binary DXF and DWG files are refused.

- **Read:** LINE, ARC, CIRCLE, LWPOLYLINE and POLYLINE (with bulges), TEXT, MTEXT, POINT and
  INSERT (blocks are exploded). SPLINE and ELLIPSE are approximated by segments. Other entities
  are counted as skipped and listed after the import.
- **Limits:** circular block references are skipped; files over 2,000,000 objects are refused.

The import dialog asks for:

- **Name.** GeoLibre does not tell plugins the file's name, so name the survey here. It shows in
  the panel and in the Layers panel as "Survey reference: <name>".
- **File CRS.** The CRS the file's coordinates are in; it defaults to the drawing's CRS, or to
  the CRS proposed for a drawing that has none (see
  [Drawing coordinate system](#drawing-coordinate-system)).
- **Units.** From the file's `$INSUNITS`, or chosen when the file does not state them.
- **Placement.** As drawn (file coordinates are CRS coordinates), or a local grid placed at an
  easting, northing and rotation: the inverse of the export's base point and rotation.

When the file's CRS differs from the drawing's, the survey is reprojected through lon/lat; arcs
and circles become segments (at most 1 mm off) and the panel marks the survey as approximated.

The reference is locked: it cannot be modified, but it can be snapped to, and its DXF layers can
be turned on and off one by one. Reload reads a newer copy of the file with the same settings;
Remove drops it. "Copy selected into drawing" picks survey objects on the map and copies them
onto the current layer, styled by that layer.

## Copying between GeoLibre and the drawing

- **Copy features into drawing** copies all, or the selected, features of a GeoLibre vector
  layer onto the current layer: lines become open polylines, each polygon ring a closed
  polyline, and points are skipped. Attributes are dropped. Needs the drawing CRS to be set.
- **Copy to GeoLibre layer** makes a new ordinary GeoLibre layer from the selection or from one
  CAD layer. Arcs and circles become segments (at most 1 mm off); each feature carries
  `cadLayer` and `cadType`. Shapes too small to form a polygon are skipped and counted.

## Exporting

Work down the sections of the Export tab.

1. **Layers.** Tick the layers to export. For each, pick a label field, turn metadata on and
   choose its fields, or, for point layers, choose Symbol or Point. "Map colours" (for layers
   coloured by data) keeps each feature's map colour; "3D" (for layers the map extrudes) adds each
   building as a closed 3D mesh on `<layer>-3D`, next to its 2D footprint. Layers that cannot be
   exported are greyed with the reason. See [Map colours and 3D](#map-colours-and-3d). The **Drawing** row ticks the drawing; "Survey
   reference (XREF-)" adds the survey on layers prefixed `XREF-`.
2. **Images.** Tick raster layers (`cog`, `raster`, `wms`, `wmts`, `xyz`, `image`, `mbtiles`) or
   basemaps. When a style has 2 or more basemap sources they appear as separate `Basemap: <source>`
   rows. Choose PNG, JPEG or WebP, the quality and the ground resolution. When **Combine ticked
   images into one** is ticked, a dedicated **Combined image** bar sets the composite format,
   quality, lossless WebP option, m/px and oversize confirmation while collapsing individual rows
   to checkboxes. If the map is in Globe projection, capture switches to flat Web Mercator
   automatically and restores Globe afterwards. The panel shows the pixel size and estimated file
   size.
3. **Site.** Pick the boundary: extent of ticked layers (the drawing and the survey count when
   ticked; objects on layers that are off do not), current view, selected polygon, sketch polygon
   or a paper frame. Add an offset, and choose Exact clipping or Keep whole features. Set the
   drawing scale, which sizes text, symbols, dimension text and linetype dashes.
4. **Coordinates.** Pick the CRS (Auto-UTM, a listed EPSG code or a custom definition) and the
   units (m, mm, ft; ft is the international foot, 0.3048 m). It defaults to the drawing CRS. The
   CRS must be projected and in metres. EPSG:3857 is offered with a warning about its scale
   error. Set a base point (none, picked on the map, typed, site centre or bottom-left) and a
   rotation. With a paper frame, "Use frame rotation" turns the drawing so the sheet is square
   to its axes. Load origin restores a previous export's placement.
5. **Files in zip.** Name the export and choose which files to include, then press Export. One
   save dialog writes one zip.

### Map colours and 3D

**Map colours.** A layer styled by data (Categorized, Graduated, rule-based or an expression)
shows a "Map colours" tick, on by default; layers with one fixed colour do not show it, because
it would change nothing. When it is on, each feature's outline, hatch and marker is written in the
exact colour it has on the map: a DXF true colour, with the nearest AutoCAD colour index for
programs that ignore true colour. A feature whose colour equals the layer's colour stays
ByLayer. Untick it to give every feature the layer's colour.

**3D.** When the map shows a layer as extruded buildings (a visible `fill-extrusion` layer), a
"3D" tick appears, on by default. Each building polygon is then also written as a closed polyface
mesh on the CAD layer `<layer>-3D` that AutoCAD, BricsCAD and Rhino open as a 3D object: walls on every outer and
inner ring, a roof at the feature's height and a floor at its base, in the export units, after
the site is cut. The 2D footprint stays on the layer's own CAD layer and takes the building's
colour, and the mesh takes the building colour too (see Map colours). Notes in the export say
when buildings were skipped: height not above the base, or a mesh over 32,767 vertices or faces,
which is left flat (footprint only).

**Exactness.** When the export CRS is the drawing CRS, the drawing reaches the DXF through a
similarity (shift, rotation and uniform scale for the units), so lines, arcs, circles and
dimensions stay exact. When the export CRS differs, the drawing is reprojected through lon/lat
and arcs are converted to short segments; the panel says "Arcs will be converted to segments
because the export CRS differs from the drawing CRS." and README.txt in the zip says so too.

**The zip:**

```
<name>_<yyyy-mm-dd>.zip
  <name>.dxf
  images/<layer>.png|jpg|webp  and the world file (.pgw, .jgw, .wpw)
  <name>.cad-origin.json
  <name>.prj
  README.txt
```

**Why is there a .prj file?** A DXF has no standard field for its coordinate system. The `.prj`
(well-known text) tells GIS and CAD-GIS programs, such as QGIS, ArcGIS, Civil 3D and Rhino's GIS
plug-ins, which CRS the DXF's coordinates are in, so the drawing lands in the right place. AutoCAD
ignores it. If you do not need it, untick "Projection (.prj)" under "Files in zip".

`README.txt` states the CRS, units, origin and, when the zip holds images, how to attach them in
AutoCAD and Rhino. The DXF holds the drawing's layers with their colours, linetypes and
lineweights, true LINE, ARC, CIRCLE, LWPOLYLINE, TEXT and DIMENSION entities (dimension style
`GCAD`), and the map layers as described in the [README](../README.md#what-it-does).

## Saving with the project

The drawing, its layers, the survey reference and the drawing CRS are saved in the GeoLibre
project and come back when it is reopened.

- Changing GeoLibre's basemap or map CRS keeps the drawing and its undo history.
- If a saved drawing holds damaged objects, they are left out with "<n> objects could not be read
  and were left out."; the rest loads. If the saved drawing cannot be read at all, the panel says
  "The saved drawing could not be read" and it stays in the project unchanged until you change
  the drawing; after that, saving replaces it.
- GeoLibre does not tell plugins whether it is opening a project or only rebuilding the map. To
  avoid losing work on a basemap change, GeoLibre CAD ignores a project state identical to the
  one it last loaded. So reopening the same, unchanged project to throw away unsaved edits keeps
  the edits: use undo instead.

## Messages and what to do

| Message                                                                     | What to do                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Drawing needs the 2D map view.                                              | Switch GeoLibre back to the MapLibre map.                                  |
| Turn off GeoLibre's <tool> tool to draw.                                    | Turn off Identify, feature selection or the Geo Editor, then run the command again. |
| Set the drawing coordinate system first.                                    | Pick a CRS at the top of the Draw tab, or run any drawing tool.            |
| Remove the survey to change the coordinate system.                          | Remove the survey, change the CRS, then import the survey again.           |
| The survey is in a different coordinate system from the drawing.            | Remove and re-import the survey so it is placed in the drawing CRS.        |
| The layer <name> is locked.                                                 | Unlock the layer in the layer manager.                                     |
| Nothing selected. Click objects on the map, or use SELECT.                  | Select objects first.                                                      |
| A drawing needs at least one layer.                                         | Add another layer before deleting this one.                                |
| Pick at least three points.                                                 | AREA by points needs three corners; pick more, or press Esc.               |
| The objects do not form a closed shape.                                     | Close the gap, or use AREA with corner points.                             |
| Several objects meet at one corner, so the shape is ambiguous…              | Use AREA with corner points instead.                                       |
| The offset is larger than the shape. / The offset is larger than the radius. | Use a smaller distance.                                                   |
| Booleans need closed shapes.                                                | Use closed polylines or circles (close a polyline with PLINE's Close).     |
| Booleans need shapes whose edges do not cross themselves.                   | Fix the self-crossing outline first.                                       |
| The shapes could not be combined. Try simplifying them.                     | Remove tiny or near-duplicate vertices and try again.                      |
| No fillet of this radius fits these objects.                                | Use a smaller radius.                                                      |
| The result has coordinates that are too large.                              | Check the typed value or scale factor.                                     |
| This is a DWG file, not a DXF.                                              | Save as DXF from your CAD program.                                         |
| This is a binary DXF. Save it as ASCII DXF and try again.                   | Save as ASCII DXF.                                                         |
| The file could not be read as UTF-8 text. Save it as DXF R2007 or later…    | Re-save the survey as DXF R2007 or later.                                  |
| The file does not state its units: check them.                              | Choose the units in the import dialog.                                     |
| That layer has no features to copy.                                         | The layer is a raster, tile or remote layer: only file layers can be copied. |
| GeoLibre layers are too large to snap to.                                   | Hide large GeoLibre layers you do not need to snap to.                     |
| Images need the flat Web Mercator map…                                      | Switch the map to the flat 2D Web Mercator view to export images.          |

## Limits

- DXF only. There is no Rhino `.3dm` output.
- GeoLibre CAD needs GeoLibre's MapLibre map (flat or globe projection). In the 3D globe (Cesium)
  renderer GeoLibre turns it off; the drawing comes back when the MapLibre map is back.
- Only projected CRSs in metres are accepted; there is no export in degrees or in US survey feet.
- Survey DXF files are read as UTF-8 text, because GeoLibre gives plugins a file's text only. A
  DXF older than R2007 saved in ANSI (cp1252) with non-ASCII text is refused with a message to
  save it as DXF R2007 or later.
- GeoLibre does not pass the survey's file name to plugins; name the survey in the import dialog.
- Rasters need the flat 2D Web Mercator map; on the globe or other renderers the Images section is
  greyed out. Images cannot cross the 180° meridian.
- AutoCAD cannot attach WebP images. Use PNG or JPEG for AutoCAD.
- Vector tiles, PMTiles, point clouds, 3D tiles and Zarr layers cannot be exported or copied yet.
  Very large file layers cannot be read by plugins, so they are reported as not exportable.
- Layer groups do not nest CAD layer names, because GeoLibre 3.14 does not expose group
  membership to plugins.
- British National Grid uses a 7-parameter Helmert transformation, about 5 m absolute accuracy.
