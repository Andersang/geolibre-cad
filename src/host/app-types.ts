/**
 * The GeoLibre host API surface this plugin uses: the template contract extended with the
 * optional read-only query and export members documented in GeoLibre's `docs/plugin-api.md`.
 * @packageDocumentation
 */

import type { Feature, Geometry } from "geojson";
import type { Map as MapLibreMap } from "maplibre-gl";
import type {
  GeoLibreAppAPI,
  GeoLibreControl,
  GeoLibreFeatureCollection,
} from "../lib/geolibre/host-api";

/**
 * Setters through which GeoLibre forwards its generic layer controls to a layer the plugin paints
 * itself (GeoLibre's `ExternalNativePaintBridge`). The host calls them on change, with the
 * layer's effective values: a hidden parent group makes `setVisibility` receive `false`.
 */
export interface HostNativePaintBridge {
  /** Apply an opacity in `[0, 1]`; supplying it keeps GeoLibre's Opacity sliders live. */
  setOpacity?: (opacity: number) => void;
  /** Apply the effective show / hide state. */
  setVisibility?: (visible: boolean) => void;
}

/**
 * Registration of a native layer the plugin drew itself, as GeoLibre's
 * `GeoLibreExternalNativeLayerRegistration` declares it (the subset this plugin uses). Unlike the
 * template contract, `sourceIds`, `opacity` and `style` are optional.
 */
export interface HostNativeLayerRegistration {
  id: string;
  name: string;
  /** Layers-panel group that should contain the layer, from `addLayerGroup`. */
  groupId?: string;
  /** Closest built-in layer type, for example `geojson`. */
  type?: string;
  /** MapLibre layer ids the plugin added. */
  nativeLayerIds: string[];
  /** MapLibre source ids backing those layers. */
  sourceIds?: string[];
  /** Inline data of a vector layer. */
  geojson?: GeoLibreFeatureCollection;
  opacity?: number;
  /** `plugin` tells the host that the plugin paints the layer. */
  paintMode?: "geolibre" | "plugin";
  /**
   * Live setters for a `paintMode: "plugin"` layer. Held outside the saved layer record, so the
   * layer must be registered again after a project is reopened.
   */
  paintBridge?: HostNativePaintBridge;
  metadata?: Record<string, unknown>;
}

/** One entry of `listLayers()`, as documented by the host. */
export interface HostLayerSummary {
  id: string;
  name: string;
  /** The store layer type, for example `geojson`, `cog`, `wms` or `vector-tiles`. */
  type: string;
  /** The layer's own visibility flag (a hidden parent group does not change it). */
  visible: boolean;
  opacity: number;
  /**
   * Id of the enclosing layer group. Not provided by GeoLibre 3.14 (GeoLibreLayerSummary has no
   * groupId); kept for forward compatibility.
   */
  groupId?: string | null;
}

/** One entry of `listLayerGroups()`. */
export interface HostLayerGroupSummary {
  id: string;
  name: string;
  /** Id of the enclosing group, or `null` for a group at the panel root. */
  parentId: string | null;
  visible: boolean;
  opacity: number;
  collapsed: boolean;
}

/**
 * File-type options of the host's open and save dialogs, mirroring GeoLibre's
 * `GeoLibreFileDialogOptions`. The host has no dialog title.
 */
export interface HostFileDialogOptions {
  /** Human-readable file-type label shown in the dialog's filter, for example `DXF`. */
  description?: string;
  /** Allowed extensions without the leading dot, for example `["dxf"]`. */
  extensions?: string[];
  /** MIME type of a browser download. */
  mimeType?: string;
  /**
   * When saving in a browser without a native save picker, ask the user for a file name first
   * instead of downloading under the suggested one.
   */
  promptName?: boolean;
}

/** The CRS the map is drawn in, or `null` on the default Web Mercator map. */
export interface HostMapCrs {
  id: string;
  code: string;
  wmsSrs?: string;
}

/** Members of the host API that the plugin reads. Every one is optional on older hosts. */
export interface HostQueryApi {
  /**
   * Let the user pick a text file and resolve with its contents, or `null` on cancel. The file's
   * name is not returned. The text is decoded as UTF-8: the desktop host rejects a file that is
   * not valid UTF-8, the web host replaces invalid bytes with U+FFFD.
   */
  importTextFile?: (options?: HostFileDialogOptions) => Promise<string | null>;
  /** Id of the layer selected in the Layers panel, or `null`. */
  getSelectedLayerId?: () => string | null;
  /** Summaries of every layer, bottom-first. */
  listLayers?: () => HostLayerSummary[];
  /** Every layer group; the flat array describes the folder tree. */
  listLayerGroups?: () => HostLayerGroupSummary[];
  /** The inline GeoJSON features of a layer. Throws for an unknown id. */
  getLayerFeatures?: (layerId: string) => Feature<Geometry | null>[];
  /** Features of the GeoEditor Sketches layers. */
  getDrawnFeatures?: () => Feature<Geometry | null>[];
  /** Features currently selected in the selected layer. */
  getSelectedFeatures?: () => Feature<Geometry | null>[];
  /**
   * The GeoLibre tool that owns map clicks right now (`"identify"`, `"feature-selection"`,
   * `"geo-editor"`), or `null` for ordinary map interaction.
   */
  getActiveMapTool?: () => string | null;
  /**
   * Calls `callback` whenever the tool that owns map clicks changes (not immediately); returns
   * the unsubscribe function.
   */
  onActiveMapToolChange?: (callback: (tool: string | null) => void) => () => void;
  /** The CRS the map is drawn in, or `null` for Web Mercator. */
  getMapCrs?: () => HostMapCrs | null;
  /**
   * Calls `listener` when the value {@link getMapCrs} returns changes (not immediately); returns
   * the unsubscribe function.
   */
  onMapCrsChange?: (listener: (crs: HostMapCrs | null) => void) => () => void;
  /**
   * Create a named Layers-panel group and return its id. A call naming layers reuses a same-named
   * group holding only some of those layers (such as one a reopened project restored).
   */
  addLayerGroup?: (name?: string, layerIds?: string[]) => string;
  /** Remove a Layers-panel group without removing its layers. */
  removeLayerGroup?: (id: string) => void;
  /** Save binary output through the host's file dialog; resolves to the saved path or `null`. */
  saveBinaryFile?: (
    filename: string,
    data: Blob | Uint8Array,
    options?: HostFileDialogOptions,
  ) => Promise<string | null>;
}

/** The host API as the plugin sees it. */
export type HostApp = Omit<
  GeoLibreAppAPI<GeoLibreControl, MapLibreMap>,
  "registerExternalNativeLayer"
> &
  HostQueryApi & {
    /**
     * Show a layer the plugin drew in the Layers panel; see {@link HostNativeLayerRegistration}.
     * Registering an existing id updates the layer and keeps its visibility and position.
     */
    registerExternalNativeLayer?: (layer: HostNativeLayerRegistration) => void;
  };
