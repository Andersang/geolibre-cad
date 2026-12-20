import { addEntities, emptyDrawing, upsertLayer } from "../../src/core/draw/model";
import type { Drawing, EntityStyle, NewEntity } from "../../src/core/draw/types";

/** ByLayer style. */
export const BY_LAYER: EntityStyle = { color: null, linetype: null, lineweight: null };

/** Builds a drawing holding one entity of every type, plus a survey reference. */
export function everyEntityDrawing(): Drawing {
  let d = upsertLayer(emptyDrawing(), {
    name: "A",
    color: { aci: 1, trueColor: 0xff8800 },
    linetype: "Dashed",
    lineweight: 25,
    on: true,
    locked: false,
  });
  const base = { layer: "A", style: BY_LAYER };
  const items: NewEntity[] = [
    { ...base, type: "line", a: [372000.123456789, 142500.987654321], b: [372010, 142505] },
    { ...base, type: "arc", c: [10, 20], r: 7.5, start: 0.1, end: 5.9 },
    { ...base, type: "circle", c: [1, 2], r: 3 },
    {
      ...base,
      type: "polyline",
      vertices: [
        { p: [0, 0], bulge: 0 },
        { p: [4, 0], bulge: 0.414213562373095 },
        { p: [4, 4], bulge: -1 },
      ],
      closed: true,
    },
    { ...base, type: "text", at: [5, 5], height: 2.5, rotation: 0.5, text: "道路" },
    {
      ...base,
      type: "dimension",
      dim: {
        kind: "linear",
        p1: [0, 0],
        p2: [10, 0],
        at: [5, 2],
        rotation: 0,
        text: null,
      },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "aligned", p1: [0, 0], p2: [10, 5], at: [5, 5], text: "10.0" },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "angular", vertex: [0, 0], p1: [5, 0], p2: [0, 5], at: [3, 3], text: null },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "radius", c: [0, 0], r: 5, angle: 0.7, text: null },
    },
    {
      ...base,
      type: "dimension",
      dim: { kind: "diameter", c: [0, 0], r: 5, angle: 1.2, text: null },
    },
  ];
  d = addEntities(d, items).drawing;
  const refLine = addEntities(emptyDrawing(), [
    { layer: "0", style: BY_LAYER, type: "line", a: [0, 0], b: [1, 1] },
  ]).drawing.entities;
  return {
    ...d,
    crs: { kind: "epsg", code: 3414 },
    currentLayer: "A",
    reference: {
      fileName: "survey.dxf",
      crs: { kind: "custom", proj4: "+proj=utm +zone=48 +datum=WGS84", wkt: null },
      units: "m",
      placement: { kind: "local", easting: 28100, northing: 38700, rotationDeg: 12.5 },
      layers: [{ name: "0", color: { aci: 7, trueColor: null }, on: true }],
      entities: refLine,
      approximate: true,
      skipped: { HATCH: 2 },
    },
  };
}
