/**
 * A fake map whose style layers evaluate paint properties with MapLibre's own expression engine,
 * the way a rendered MapLibre style layer does through `layer.paint.get(prop).evaluate(...)`.
 * @packageDocumentation
 */

import { createPropertyExpression, latest } from "@maplibre/maplibre-gl-style-spec";
import type { Map as MapLibreMap } from "maplibre-gl";

/** A style layer of the fake map. */
export interface EvaluableStyleLayer {
  id: string;
  type: "fill" | "line" | "circle" | "fill-extrusion";
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
}

/** The zoom the fake paint values are evaluated at. */
const ZOOM = 15;

/** The evaluated paint value of one property, as MapLibre's `PossiblyEvaluatedPropertyValue`. */
interface PaintValue {
  evaluate: (feature: unknown, featureState: unknown) => unknown;
}

/** Compiles one paint property (its default when unset) into an evaluable value. */
function paintValue(layer: EvaluableStyleLayer, prop: string): PaintValue {
  const specs = (latest as unknown as Record<string, Record<string, unknown>>)[
    `paint_${layer.type}`
  ];
  const spec = specs?.[prop] as { default?: unknown } | undefined;
  if (!spec) throw new Error(`unknown paint property ${prop}`);
  const raw = layer.paint?.[prop] ?? spec.default;
  const compiled = createPropertyExpression(raw, prop, spec as never);
  if (compiled.result !== "success") throw new Error(`bad expression for ${prop}`);
  const expression = compiled.value;
  return {
    evaluate: (feature, featureState): unknown =>
      expression.evaluate({ zoom: ZOOM }, feature as never, featureState as never) as unknown,
  };
}

/**
 * Builds a fake map with the given style layers.
 * @param layers - The style layers.
 * @returns A map answering `getStyle`, `getLayer` (with evaluable `paint`), `getPaintProperty`,
 *   `getLayoutProperty` and `getSource`.
 */
export function makeEvaluableMap(layers: readonly EvaluableStyleLayer[]): MapLibreMap {
  const find = (id: string): EvaluableStyleLayer | undefined => layers.find((l) => l.id === id);
  const map = {
    getStyle: () => ({ version: 8, sources: {}, layers: layers.map((l) => ({ ...l })) }),
    getLayer: (id: string) => {
      const layer = find(id);
      if (!layer) return undefined;
      return { id, type: layer.type, paint: { get: (prop: string) => paintValue(layer, prop) } };
    },
    getPaintProperty: (id: string, name: string) => find(id)?.paint?.[name],
    getLayoutProperty: (id: string, name: string) => find(id)?.layout?.[name],
    getSource: () => ({ type: "geojson" }),
  };
  return map as unknown as MapLibreMap;
}
