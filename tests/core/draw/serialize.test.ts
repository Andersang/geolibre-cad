import { describe, expect, it } from "vitest";
import {
  DrawingFormatError,
  parseDrawing,
  parseDrawingLenient,
  serializeDrawing,
} from "../../../src/core/draw/serialize";
import type { Drawing } from "../../../src/core/draw/types";
import { everyEntityDrawing } from "../../helpers/draw-fixtures";

function roundTrip(d: Drawing): Drawing {
  return parseDrawing(JSON.parse(JSON.stringify(serializeDrawing(d))));
}

interface Raw {
  crs: unknown;
  currentLayer: unknown;
  entities: Record<string, unknown>[];
  reference: Record<string, unknown>;
}

/** Serialises the fixture and lets the caller corrupt the plain JSON. */
function corrupt(edit: (raw: Raw) => void): unknown {
  const raw = JSON.parse(JSON.stringify(serializeDrawing(everyEntityDrawing()))) as Raw;
  edit(raw);
  return raw;
}

/** Returns the raw entity at `index`, which must exist. */
function entity(raw: Raw, index: number): Record<string, unknown> {
  const found = raw.entities[index];
  if (!found) throw new Error("missing fixture entity");
  return found;
}

describe("serialization", () => {
  it("round-trips a drawing with every entity type and a reference", () => {
    const d = everyEntityDrawing();
    expect(d.entities.map((e) => e.type)).toEqual([
      "line",
      "arc",
      "circle",
      "polyline",
      "text",
      "dimension",
      "dimension",
      "dimension",
      "dimension",
      "dimension",
    ]);
    expect(roundTrip(d)).toEqual(d);
  });

  it("migrates an earlier drawing drawn on layer 0 to a current Layer 1", () => {
    const zero = {
      name: "0",
      color: { aci: 7, trueColor: null },
      linetype: "Continuous",
      lineweight: -3,
      on: true,
      locked: false,
    };
    const saved = {
      version: 1,
      crs: null,
      layers: [zero],
      currentLayer: "0",
      entities: [
        {
          id: "e1",
          layer: "0",
          style: { color: null, linetype: null, lineweight: null },
          type: "line",
          a: [0, 0],
          b: [1, 1],
        },
      ],
      dimStyle: { textHeight: 2.5, arrowSize: 2.5, extOffset: 1.25, extBeyond: 1.25, decimals: 3 },
      nextId: 2,
      reference: null,
    };
    for (const d of [parseDrawing(saved), parseDrawingLenient(saved).drawing]) {
      expect(d.currentLayer).toBe("Layer 1");
      expect(d.layers.map((l) => l.name)).toEqual(["0", "Layer 1"]);
      expect(d.entities.map((e) => e.layer)).toEqual(["0"]);
    }
  });

  it("rejects an unsupported version", () => {
    expect(() => parseDrawing({ version: 2 })).toThrow(DrawingFormatError);
    expect(() => parseDrawing(null)).toThrow(DrawingFormatError);
  });

  it("rejects a negative radius", () => {
    expect(() => parseDrawing(corrupt((r) => (entity(r, 2).r = -1)))).toThrow(DrawingFormatError);
  });

  it("rejects a non-finite coordinate", () => {
    // JSON turns NaN into null, which is not a number either.
    expect(() => parseDrawing(corrupt((r) => ((entity(r, 0).a as unknown[])[0] = null)))).toThrow(
      DrawingFormatError,
    );
    expect(() => parseDrawing(corrupt((r) => ((entity(r, 0).a as unknown[])[0] = NaN)))).toThrow(
      DrawingFormatError,
    );
  });

  it("rejects an entity on an undefined layer", () => {
    expect(() => parseDrawing(corrupt((r) => (entity(r, 0).layer = "nope")))).toThrow(
      DrawingFormatError,
    );
  });

  it("rejects an undefined current layer and duplicate ids", () => {
    expect(() => parseDrawing(corrupt((r) => (r.currentLayer = "nope")))).toThrow(
      DrawingFormatError,
    );
    expect(() => parseDrawing(corrupt((r) => (entity(r, 1).id = entity(r, 0).id)))).toThrow(
      DrawingFormatError,
    );
  });

  it("round-trips a reference's optional file CRS", () => {
    const d = everyEntityDrawing();
    if (!d.reference) throw new Error("missing fixture reference");
    const withFileCrs: Drawing = {
      ...d,
      reference: { ...d.reference, fileCrs: { kind: "epsg", code: 3414 } },
    };
    expect(roundTrip(withFileCrs)).toEqual(withFileCrs);
    expect(roundTrip(d).reference).not.toHaveProperty("fileCrs");
    expect(() =>
      parseDrawing(corrupt((r) => (r.reference.fileCrs = { kind: "auto-utm" }))),
    ).toThrow(DrawingFormatError);
  });

  it("rejects an unresolved auto-utm CRS, in the drawing and in the reference", () => {
    expect(() => parseDrawing(corrupt((r) => (r.crs = { kind: "auto-utm" })))).toThrow(
      DrawingFormatError,
    );
    expect(() => parseDrawing(corrupt((r) => (r.reference.crs = { kind: "auto-utm" })))).toThrow(
      DrawingFormatError,
    );
  });

  it("normalises arc angles into [0, 2π)", () => {
    const parsed = parseDrawing(
      corrupt((r) => {
        entity(r, 1).start = -0.5;
        entity(r, 1).end = 7;
      }),
    );
    const arc = parsed.entities[1];
    if (arc?.type !== "arc") throw new Error("expected an arc");
    expect(arc.start).toBeCloseTo(2 * Math.PI - 0.5, 12);
    expect(arc.end).toBeCloseTo(7 - 2 * Math.PI, 12);
  });

  it("rejects an unsupported version on an otherwise valid drawing", () => {
    expect(() =>
      parseDrawing({ ...(serializeDrawing(everyEntityDrawing()) as object), version: 2 }),
    ).toThrow(/version/);
  });

  it("rejects entity ids that are not of the form e<N>", () => {
    expect(() => parseDrawing(corrupt((r) => (entity(r, 0).id = "line1")))).toThrow(
      DrawingFormatError,
    );
    expect(() => parseDrawing(corrupt((r) => (entity(r, 0).id = "e0")))).toThrow(
      DrawingFormatError,
    );
  });

  it("rejects a nextId that does not exceed every entity id", () => {
    expect(() =>
      parseDrawing(corrupt((r) => ((r as unknown as { nextId: number }).nextId = 10))),
    ).toThrow(/nextId/);
  });

  it("rejects a linear dimension without a finite rotation", () => {
    const dim = (r: Raw): Record<string, unknown> => entity(r, 5).dim as Record<string, unknown>;
    expect(() => parseDrawing(corrupt((r) => delete dim(r).rotation))).toThrow(DrawingFormatError);
    expect(() => parseDrawing(corrupt((r) => (dim(r).rotation = NaN)))).toThrow(DrawingFormatError);
  });

  it("normalises a linear dimension's rotation into [0, 2π)", () => {
    const parsed = parseDrawing(
      corrupt((r) => ((entity(r, 5).dim as Record<string, unknown>).rotation = -Math.PI / 2)),
    );
    const e = parsed.entities[5];
    if (e?.type !== "dimension" || e.dim.kind !== "linear") throw new Error("expected linear");
    expect(e.dim.rotation).toBeCloseTo(1.5 * Math.PI, 12);
  });

  it("normalises a tiny negative arc angle to 0, not 2π", () => {
    const parsed = parseDrawing(corrupt((r) => (entity(r, 1).start = -1e-17)));
    const arc = parsed.entities[1];
    if (arc?.type !== "arc") throw new Error("expected an arc");
    expect(arc.start).toBe(0);
  });
});

describe("parseDrawingLenient", () => {
  it("leaves out and counts entities that cannot be read, keeping the rest", () => {
    const raw = corrupt((r) => {
      entity(r, 0).a = [null, 0];
      entity(r, 2).type = "blob";
      r.entities.push({ ...entity(r, 1) });
    });
    const { drawing, dropped } = parseDrawingLenient(raw);
    expect(dropped).toBe(3);
    expect(drawing.entities.map((e) => e.id)).toEqual(
      everyEntityDrawing()
        .entities.map((e) => e.id)
        .filter((id) => id !== "e1" && id !== "e3"),
    );
  });

  it("raises a nextId that does not exceed every entity id", () => {
    const raw = corrupt((r) => {
      (r as unknown as { nextId: number }).nextId = 1;
    });
    const { drawing, dropped } = parseDrawingLenient(raw);
    expect(dropped).toBe(0);
    expect(drawing.nextId).toBe(everyEntityDrawing().nextId);
  });

  it("still refuses a drawing that cannot be read at all", () => {
    expect(() => parseDrawingLenient({ version: 2 })).toThrow(DrawingFormatError);
    expect(() =>
      parseDrawingLenient(
        corrupt((r) => {
          r.currentLayer = "nope";
        }),
      ),
    ).toThrow(DrawingFormatError);
  });
});
