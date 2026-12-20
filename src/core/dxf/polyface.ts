/**
 * A polyface mesh (a POLYLINE with flag 64) for `@tarikjabiri/dxf`, whose own POLYLINE writes
 * only 2D and 3D polylines: AcDbPolyFaceMesh header, vertex records, face records and SEQEND.
 * @packageDocumentation
 */

import {
  BoundingBox,
  Polyline,
  PolylineFlags,
  SeqEnd,
  Vertex,
  point3d,
  type CommonEntityOptions,
  type Dxfier,
  type boundingBox_t,
} from "@tarikjabiri/dxf";
import type { CadMeshFace, Vec3 } from "../types";

/** VERTEX flags of a polyface position: 3D polygon mesh vertex plus polyface mesh vertex. */
const POSITION_FLAGS = 128 | 64;

/** VERTEX flags of a polyface face record. */
const FACE_FLAGS = 128;

/** Groups of a face record's vertex indices. */
const FACE_INDEX_CODES = [71, 72, 73, 74] as const;

/** A polyface position: AcDbVertex, AcDbPolyFaceMeshVertex, its location and flags 192. */
class PositionRecord extends Vertex {
  constructor(at: Vec3, options: CommonEntityOptions) {
    super(point3d(at[0], at[1], at[2]), options);
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.subclassMarker("AcDbPolyFaceMeshVertex");
    dx.point3d(this.point);
    dx.push(70, POSITION_FLAGS);
  }
}

/**
 * A polyface face record: AcDbFaceRecord, flags 128 and up to four 1-based vertex indices; a
 * negative index hides the edge that starts at that vertex.
 */
class FaceRecord extends Vertex {
  readonly #indices: number[];

  constructor(face: CadMeshFace, options: CommonEntityOptions) {
    super(point3d(0, 0, 0), options);
    this.subclassMarker = "AcDbFaceRecord";
    if (face.indices.length > FACE_INDEX_CODES.length) {
      throw new RangeError(`Face has ${String(face.indices.length)} vertices (maximum 4)`);
    }
    this.#indices = face.indices.map((index, k) =>
      face.hiddenEdges[k] ? -(index + 1) : index + 1,
    );
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.point3d(this.point);
    dx.push(70, FACE_FLAGS);
    this.#indices.forEach((index, k) => {
      dx.push(FACE_INDEX_CODES[k] ?? FACE_INDEX_CODES[3], index);
    });
  }
}

/** A closed polyface mesh written as POLYLINE flag 64. */
export class PolyfaceMesh extends Polyline {
  readonly #positions: PositionRecord[];
  readonly #faces: FaceRecord[];
  readonly #seqEnd = new SeqEnd();

  /**
   * Creates the mesh; its records carry the same layer and colour as the POLYLINE.
   *
   * @param vertices - The mesh vertices.
   * @param faces - The faces, 3 or 4 indices each (0-based).
   * @param options - The layer and colour.
   */
  constructor(
    vertices: readonly Vec3[],
    faces: readonly CadMeshFace[],
    options: CommonEntityOptions,
  ) {
    super([], { ...options, flags: PolylineFlags.PolyfaceMesh });
    this.subclassMarker = "AcDbPolyFaceMesh";
    this.#positions = vertices.map((v) => new PositionRecord(v, options));
    this.#faces = faces.map((f) => new FaceRecord(f, options));
    if (options.layerName !== undefined) this.#seqEnd.layerName = options.layerName;
  }

  /** The box of the mesh's vertices. */
  override boundingBox(): boundingBox_t {
    return BoundingBox.verticesBBox(this.#positions.map((v) => v.point));
  }

  protected override dxfyChild(dx: Dxfier): void {
    dx.push(66, 1);
    dx.point3d(point3d(0, 0, 0));
    dx.push(70, this.flags);
    dx.push(71, this.#positions.length);
    dx.push(72, this.#faces.length);
    for (const record of [...this.#positions, ...this.#faces, this.#seqEnd]) {
      record.ownerBlockRecord = this.handle;
      record.dxfy(dx);
    }
  }
}
