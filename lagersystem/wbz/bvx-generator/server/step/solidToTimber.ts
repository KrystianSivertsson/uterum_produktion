import type { Drilling, Lap, Operation, Part, SawCut } from "../../shared/schema.ts";
import { isRef, parseStep, type StepFile, type StepInstance, type StepValue } from "./parser.ts";
import { canonical, cross, dot, normalize, roundTo, scale, sub, type Vec3 } from "./geometry.ts";
import type { BtlExtraProcess } from "../btl/writer.ts";

/**
 * Konverterar 3D-solider ur en STEP-fil till timber-delar med kap och
 * borrningar (motsvarigheten till hsbCAD:s "solid till balk").
 *
 * Metod per solid:
 *  1. Lokalt koordinatsystem ur de dominerande planytenormalerna.
 *  2. Längd/höjd/bredd ur hörnpunkternas utbredning (längd = störst,
 *     höjd = minsta tvärmåttet).
 *  3. Ändytor → SawCut (vinklade ytor ger Angle/Bevel ≠ 90).
 *  4. Cylinderytor vinkelräta mot balkaxeln → Drilling.
 *
 * Det som inte känns igen (urtag, snedborrningar, friformsytor)
 * rapporteras som varningar i stället för att gissas.
 */

interface PlaneFace {
  kind: "plane";
  origin: Vec3;
  normal: Vec3; // utåtriktad (justerad med same_sense)
  vertices: Vec3[];
  hasInnerLoop: boolean;
  straightBoundary: boolean;
}

interface CylinderFace {
  kind: "cylinder";
  origin: Vec3;
  axis: Vec3;
  radius: number;
  vertices: Vec3[];
}

interface OtherFace {
  kind: "other";
  surfaceType: string;
  vertices: Vec3[];
}

type Face = PlaneFace | CylinderFace | OtherFace;

export interface StepImportResult {
  parts: Part[];
  warnings: string[];
  extraProcesses?: BtlExtraProcess[][];
}

const PARALLEL_TOL = 0.999;
const SIDE_FACE_TOL = 0.05;
/** Ändkap måste vara ändlika: minst 45° mot balkaxeln (|n·L̂| ≥ cos 45°) */
const END_FACE_TOL = Math.SQRT1_2;
/** Urtagsbottnar får luta upp till 15° mot balksidan (birdsmouth i platta delar) */
const LAP_FLOOR_MAX_TILT_DEG = 15;
/**
 * Branta birdsmouth-säten (OCC-genererad STEP från uterum-konfiguratorn)
 * lutar upp till ~30°, men BARA rent i längdplanet. Tillåts när snittet
 * saknar tvärkomponent — annars förväxlas snedskurna tapptoppar
 * (tvärled, hanteras av detectAngledCuts) med urtagsbottnar.
 */
const LAP_FLOOR_STEEP_TILT_DEG = 30;
const LAP_FLOOR_CROSS_TILT_TOL = 0.05;

/**
 * Sidnumrering (Hundegger/BTL-referenssida) per lokal axel och riktning.
 * Antagen konvention — verifiera mot maskinuppställningen och justera
 * här om sidorna hamnar spegelvänt.
 */
const SIDE_HEIGHT_MIN = 3;
const SIDE_HEIGHT_MAX = 1;
const SIDE_WIDTH_MIN = 2;
const SIDE_WIDTH_MAX = 4;

function asList(value: StepValue): StepValue[] {
  if (!Array.isArray(value)) throw new Error(`Väntade lista, fick ${JSON.stringify(value)}`);
  return value;
}

function readPoint(file: StepFile, ref: StepValue, unitScale: number): Vec3 {
  const instance = file.deref(ref);
  const coords = asList(instance.args[1]).map((component) => Number(component) * unitScale);
  return [coords[0], coords[1], coords[2] ?? 0];
}

function readDirection(file: StepFile, ref: StepValue): Vec3 {
  const instance = file.deref(ref);
  const coords = asList(instance.args[1]).map(Number);
  return normalize([coords[0], coords[1], coords[2] ?? 0]);
}

function readPlacement(file: StepFile, ref: StepValue, unitScale: number): { origin: Vec3; z: Vec3 } {
  const instance = file.deref(ref);
  const origin = readPoint(file, instance.args[1], unitScale);
  const z = instance.args[2] != null ? readDirection(file, instance.args[2]) : ([0, 0, 1] as Vec3);
  return { origin, z };
}

function isStraightEdge(file: StepFile, ref: StepValue): boolean {
  for (let i = 0; i < 4 && isRef(ref); i++) {
    const curve = file.instances.get(ref.ref);
    if (!curve) return false;
    if (curve.type === "LINE") return true;
    if (!["SURFACE_CURVE", "SEAM_CURVE", "TRIMMED_CURVE"].includes(curve.type)) return false;
    ref = curve.args[1];
  }
  return false;
}

function collectFaceVertices(file: StepFile, boundRefs: StepValue[], unitScale: number): { vertices: Vec3[]; linear: boolean } {
  const seen = new Set<string>();
  const vertices: Vec3[] = [];
  let linear = true;
  for (const boundRef of boundRefs) {
    if (!isRef(boundRef)) continue;
    const bound = file.deref(boundRef);
    if (bound.type !== "FACE_OUTER_BOUND" && bound.type !== "FACE_BOUND") continue;
    if (!isRef(bound.args[1])) continue;
    const loop = file.deref(bound.args[1]);
    if (loop.type !== "EDGE_LOOP") continue; // degenererade filer utan topologi
    for (const orientedEdgeRef of asList(loop.args[1])) {
      if (!isRef(orientedEdgeRef)) continue;
      const orientedEdge = file.deref(orientedEdgeRef);
      const edgeCurveRef = orientedEdge.type === "ORIENTED_EDGE" ? orientedEdge.args[3] : orientedEdgeRef;
      if (!isRef(edgeCurveRef)) continue;
      const edgeCurve = file.deref(edgeCurveRef);
      if (edgeCurve.type !== "EDGE_CURVE") continue;
      if (!isStraightEdge(file, edgeCurve.args[3])) linear = false;
      for (const vertexRef of [edgeCurve.args[1], edgeCurve.args[2]]) {
        if (!isRef(vertexRef)) continue;
        const vertexPoint = file.deref(vertexRef);
        if (vertexPoint.type !== "VERTEX_POINT") continue;
        const point = readPoint(file, vertexPoint.args[1], unitScale);
        const key = point.map((component) => component.toFixed(6)).join(",");
        if (!seen.has(key)) {
          seen.add(key);
          vertices.push(point);
        }
      }
    }
  }
  return { vertices, linear };
}

function readFace(file: StepFile, faceRef: StepValue, unitScale: number): Face | null {
  const face = file.deref(faceRef);
  if (face.type !== "ADVANCED_FACE" && face.type !== "FACE_SURFACE") return null;
  const bounds = asList(face.args[1]);
  const { vertices, linear } = collectFaceVertices(file, bounds, unitScale);
  const surface = file.deref(face.args[2]);
  const sameSense = face.args[3] !== false;

  if (surface.type === "PLANE") {
    const { origin, z } = readPlacement(file, surface.args[1], unitScale);
    return { kind: "plane", origin, normal: sameSense ? z : scale(z, -1), vertices, hasInnerLoop: bounds.length > 1, straightBoundary: linear };
  }
  if (surface.type === "CYLINDRICAL_SURFACE") {
    const { origin, z } = readPlacement(file, surface.args[1], unitScale);
    return { kind: "cylinder", origin, axis: z, radius: Number(surface.args[2]) * unitScale, vertices };
  }
  return { kind: "other", surfaceType: surface.type, vertices };
}

/**
 * Ungefärlig ytarea: hörnpunkternas utbredning i två ortogonala
 * riktningar i planet. Exakt för rektanglar, tillräcklig som vikt.
 */
function faceWeight(face: PlaneFace): number {
  if (face.vertices.length < 2) return 1;
  const arbitrary: Vec3 = Math.abs(face.normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(face.normal, arbitrary));
  const v = cross(face.normal, u);
  const uValues = face.vertices.map((vertex) => dot(vertex, u));
  const vValues = face.vertices.map((vertex) => dot(vertex, v));
  const area =
    (Math.max(...uValues) - Math.min(...uValues)) * (Math.max(...vValues) - Math.min(...vValues));
  return Math.max(area, 1);
}

/**
 * Dominant ortogonal treaxel ur planytenormalerna, viktad efter ytarea.
 * Area (inte antal ytor) avgör så att en lutande balks stora ovan- och
 * undersidor vinner över många små urtags- och kapytor som följer
 * byggnadens axlar — annars blir måtten bounding box i fel riktning.
 */
function detectFrameAxes(faces: Face[]): [Vec3, Vec3, Vec3] {
  const clusters: { direction: Vec3; weight: number }[] = [];
  for (const face of faces) {
    if (face.kind !== "plane") continue;
    const direction = canonical(face.normal);
    const weight = faceWeight(face);
    const existing = clusters.find((cluster) => dot(cluster.direction, direction) > PARALLEL_TOL);
    if (existing) existing.weight += weight;
    else clusters.push({ direction, weight });
  }
  clusters.sort((a, b) => b.weight - a.weight);

  const a1 = clusters[0]?.direction ?? ([1, 0, 0] as Vec3);
  const a2candidate = clusters.find((cluster) => Math.abs(dot(cluster.direction, a1)) < 0.001)?.direction;
  const a2 = a2candidate ?? (Math.abs(a1[0]) < 0.9 ? normalize(cross(a1, [1, 0, 0])) : normalize(cross(a1, [0, 1, 0])));
  const a3 = normalize(cross(a1, a2));
  return [a1, a2, a3];
}

interface Frame {
  length: Vec3;
  height: Vec3;
  width: Vec3;
  min: Vec3; // minsta koordinat per axel (length, height, width)
  dims: { length: number; height: number; width: number };
}

function buildFrame(faces: Face[]): Frame {
  const axes = detectFrameAxes(faces);

  let points = faces.flatMap((face) => face.vertices);
  if (points.length === 0) {
    // Degenererad fil utan topologi: använd ytornas placeringspunkter
    points = faces.filter((face): face is PlaneFace => face.kind === "plane").map((face) => face.origin);
  }
  if (points.length === 0) throw new Error("Soliden saknar både hörnpunkter och plana ytor");

  const extents = axes.map((axis) => {
    const values = points.map((point) => dot(point, axis));
    return { min: Math.min(...values), max: Math.max(...values) };
  });
  const sizes = extents.map((extent) => extent.max - extent.min);

  const order = [0, 1, 2].sort((a, b) => sizes[b] - sizes[a]);
  const lengthIndex = order[0];
  // Höjd = minsta tvärmåttet, bredd = största (samma konvention som hsbCAD:s export)
  const heightIndex = sizes[order[1]] <= sizes[order[2]] ? order[1] : order[2];
  const widthIndex = heightIndex === order[1] ? order[2] : order[1];

  return {
    length: axes[lengthIndex],
    height: axes[heightIndex],
    width: axes[widthIndex],
    min: [extents[lengthIndex].min, extents[heightIndex].min, extents[widthIndex].min],
    dims: {
      length: sizes[lengthIndex],
      height: sizes[heightIndex],
      width: sizes[widthIndex],
    },
  };
}

function toLocal(frame: Frame, point: Vec3): Vec3 {
  return [
    dot(point, frame.length) - frame.min[0],
    dot(point, frame.height) - frame.min[1],
    dot(point, frame.width) - frame.min[2],
  ];
}

/** BTL-sidor i delens [längd, höjd, bredd]-ram. */
function btlSides(frame: Frame) {
  const { height: h, width: w } = frame.dims;
  return [
    { side: 1, origin: [0, 0, 0] as Vec3, edge: [0, 0, 1] as Vec3, normal: [0, -1, 0] as Vec3 },
    { side: 2, origin: [0, h, 0] as Vec3, edge: [0, -1, 0] as Vec3, normal: [0, 0, -1] as Vec3 },
    { side: 3, origin: [0, h, w] as Vec3, edge: [0, 0, -1] as Vec3, normal: [0, 1, 0] as Vec3 },
    { side: 4, origin: [0, 0, w] as Vec3, edge: [0, 1, 0] as Vec3, normal: [0, 0, 1] as Vec3 },
  ];
}

const SURFACE_TOL = 0.1;

function rectangular(points: Vec3[], a: number, b: number, loA: number, hiA: number, loB: number, hiB: number): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < SURFACE_TOL;
  return hiA - loA > SURFACE_TOL && hiB - loB > SURFACE_TOL &&
    [loA, hiA].every((x) => [loB, hiB].every((y) => points.some((p) => near(p[a], x) && near(p[b], y)))) &&
    points.every((p) => near(p[a], loA) || near(p[a], hiA) || near(p[b], loB) || near(p[b], hiB));
}

function btlPocket(frame: Frame, crossIndex: 1 | 2, openTowardMax: boolean, x0: number, x1: number, cross0: number, cross1: number, depth: number): BtlExtraProcess {
  const side = crossIndex === 2 ? (openTowardMax ? 3 : 1) : (openTowardMax ? 4 : 2);
  const width = crossIndex === 2 ? frame.dims.width : frame.dims.height;
  const reversed = side === 2 || side === 3;
  const y0 = reversed ? width - cross1 : cross0;
  const y1 = reversed ? width - cross0 : cross1;
  const open = (x0 < SURFACE_TOL ? 1 : 0) | (frame.dims.length - x1 < SURFACE_TOL ? 2 : 0)
    | (y0 < SURFACE_TOL ? 4 : 0) | (width - y1 < SURFACE_TOL ? 8 : 0);
  return { key: `4-032-${side}`, name: "Rektangulär STEP-ficka",
    params: [["P01", x0], ["P02", Math.max(0, y0)], ["P04", open], ["P11", depth], ["P12", x1 - x0], ["P13", y1 - y0]] };
}

/** Inverterar 030 från bottenplanet och dess tvärgående kanter i STEP. */
function btlSlopingLap(frame: Frame, face: PlaneFace, faces: Face[], axisIndex: 1 | 2): BtlExtraProcess | null {
  if (!face.straightBoundary || face.hasInnerLoop) return null;
  const normal = [dot(face.normal, frame.length), dot(face.normal, frame.height), dot(face.normal, frame.width)] as Vec3;
  const side = btlSides(frame).find((s) => Math.abs(s.normal[axisIndex]) === 1 && dot(s.normal, normal) > 0);
  if (!side) return null;
  const crossIndex = axisIndex === 1 ? 2 : 1;
  if (Math.abs(normal[crossIndex]) > 1e-4 || Math.abs(normal[0]) < 0.001) return null;
  const points = face.vertices.map((p) => toLocal(frame, p));
  const low = Math.min(...points.map((p) => p[0]));
  const high = Math.max(...points.map((p) => p[0]));
  const width = crossIndex === 1 ? frame.dims.height : frame.dims.width;
  const near = (a: number, b: number) => Math.abs(a - b) < SURFACE_TOL;
  const edges = [low, high].map((x) => points.filter((p) => near(p[0], x)));
  if (points.length < 4 || points.some((p) => !near(p[0], low) && !near(p[0], high))) return null;
  if (edges.some((edge) => !edge.some((p) => near(p[crossIndex], 0)) || !edge.some((p) => near(p[crossIndex], width)))) return null;

  const closed = edges.map((edge, i) => faces.some((wall) => {
    if (wall === face || wall.kind !== "plane" || (i === 0 ? 1 : -1) * dot(wall.normal, frame.length) < 0.7 ||
        Math.abs(dot(wall.normal, face.normal)) > 1e-4) return false;
    const corners = wall.vertices.map((p) => toLocal(frame, p));
    return edge.every((a) => corners.some((b) => Math.hypot(...sub(a, b)) < SURFACE_TOL));
  }));
  const atStart = near(low, 0), atEnd = near(high, frame.dims.length);
  const end = closed[0] ? 0 : closed[1] ? 1 : atStart && !atEnd ? 1 : atEnd && !atStart ? 0 : -1;
  if (end < 0) return null;
  const group = end === 0 ? 4 : 3;
  const floor = edges[end][0];
  const depth = dot(sub(side.origin, floor), side.normal);
  const s = dot(side.normal, normal);
  const angle = Math.atan2(s, (group === 4 ? 1 : -1) * normal[0]) * 180 / Math.PI;
  // P01 är väggens skärning med referenssidan. P12 mäts längs det lutande golvet.
  const x = floor[0] + depth * normal[0] / s;
  const open = 12 | (!closed[1 - end] ? (end === 1 && atStart ? 1 : end === 0 && atEnd ? 2 : 0) : 0);
  return { key: `${group}-030-${side.side}`, name: "Sned STEP-ficka",
    params: [["P01", x], ["P02", 0], ["P03", 0], ["P04", open], ["P06", 90], ["P07", angle],
      ["P08", 0], ["P09", 90], ["P10", 90], ["P11", depth], ["P12", (high - low) / s], ["P14", width]] };
}

interface EndPlane { face: PlaneFace; n: Vec3; r: Vec3; vertices: Vec3[] }
interface BtlEndCut { faces: PlaneFace[]; process: BtlExtraProcess }
const cutAngle = (n: Vec3, edge: Vec3) => Math.atan2(Math.abs(n[0]), dot(n, edge)) * 180 / Math.PI;

function doubleEndCut(frame: Frame, group: 1 | 2, planes: EndPlane[]): BtlEndCut | undefined {
  for (const side of btlSides(frame)) {
    const { height, width, length } = frame.dims;
    const crossWidth = side.side % 2 ? width : height;
    const crossDepth = side.side % 2 ? height : width;
    const lines = planes.filter((p) => Math.abs(dot(p.n, side.normal)) < 1e-4).map((p) => ({
      ...p,
      x: p.r[0] + dot(p.n, sub(p.r, [p.r[0], side.origin[1], side.origin[2]])) / p.n[0],
      m: -dot(p.n, side.edge) / p.n[0],
    }));
    for (const a of lines) for (const b of lines) {
      if (Math.abs(a.m - b.m) < 1e-4 || (group === 2 ? a.x <= b.x : a.x >= b.x)) continue;
      const y = (b.x - a.x) / (a.m - b.m);
      if (y <= SURFACE_TOL || y >= crossWidth - SURFACE_TOL) continue;
      const x = a.x + a.m * y;
      if (x < -SURFACE_TOL || x > length + SURFACE_TOL) continue;
      const spans = (p: EndPlane, min: number, max: number) => rectangular(p.vertices.map((v): Vec3 => {
        const offset = sub(v, side.origin);
        return [v[0], dot(offset, side.edge), -dot(offset, side.normal)];
      }), 1, 2, min, max, 0, crossDepth);
      if (!spans(a, 0, y) || !spans(b, y, crossWidth)) continue;
      return { faces: [a.face, b.face], process: { key: `${group}-011-${side.side}`, name: "Dubbelkap från STEP-ytor",
        params: [["P01", Math.max(0, x)], ["P02", y], ["P06", cutAngle(a.n, side.edge)], ["P07", 90],
          ["P08", cutAngle(b.n, side.edge)], ["P09", 90]] } };
    }
  }
}

/** Verkliga ändplan som tillsammans täcker hela tvärsnittet. */
function btlEndCuts(frame: Frame, faces: Face[]): Map<1 | 2, BtlEndCut> {
  const out = new Map<1 | 2, BtlEndCut>();
  const endPlanes: Record<1 | 2, EndPlane[]> = { 1: [], 2: [] };
  const points = faces.flatMap((f) => f.vertices.map((p) => toLocal(frame, p)));
  const { length, height, width } = frame.dims;
  for (const face of faces) {
    if (face.kind !== "plane" || face.hasInnerLoop || !face.straightBoundary || face.vertices.length < 4) continue;
    const n: Vec3 = [dot(face.normal, frame.length), dot(face.normal, frame.height), dot(face.normal, frame.width)];
    if (Math.abs(n[0]) < SIDE_FACE_TOL) continue;
    const r = toLocal(frame, face.vertices[0]);
    if (!points.every((p) => dot(n, sub(p, r)) <= SURFACE_TOL)) continue;
    const vertices = face.vertices.map((p) => toLocal(frame, p));
    const group = n[0] < 0 ? 2 : 1;
    const reachesEnd = vertices.some((p) => Math.abs(p[0] - (group === 2 ? 0 : length)) < SURFACE_TOL);
    if (!reachesEnd) continue;
    endPlanes[group].push({ face, n, r, vertices });
    if (!rectangular(vertices, 1, 2, 0, height, 0, width)) continue;
    const side = btlSides(frame).sort((a, b) => Math.abs(dot(n, a.normal)) - Math.abs(dot(n, b.normal)))[0];
    const x = Math.max(0, Math.min(length, r[0] - dot(n, sub(side.origin, [0, r[1], r[2]])) / n[0]));
    const p06 = cutAngle(n, side.edge);
    const p07 = Math.acos(Math.max(-1, Math.min(1, -dot(n, side.normal)))) * 180 / Math.PI;
    out.set(group, { faces: [face], process: { key: `${group}-010-${side.side}`, name: "Ändkap från STEP-yta",
      params: [["P01", x], ["P02", 0], ["P03", 0], ["P06", p06], ["P07", p07]] } });
  }
  for (const group of [1, 2] as const) {
    if (out.has(group)) continue;
    const cut = doubleEndCut(frame, group, endPlanes[group]);
    if (cut) out.set(group, cut);
  }
  return out;
}

/**
 * Rektangulära urtag: en planyta parallell med en balksida men belägen
 * inne i balken tolkas som urtagsbotten. Fullbreddsurtag blir Lap;
 * delbreddsfickor rapporteras som varning (BVX Lap saknar breddmått).
 */
function detectLaps(
  frame: Frame,
  faces: Face[],
  warnings: string[],
  partName: string,
  extra?: BtlExtraProcess[],
): { ops: Lap[]; spans: [number, number][] } {
  const INSIDE_TOL = 0.5;
  const ops: Lap[] = [];
  const spans: [number, number][] = [];

  const sides = [
    { axisIndex: 1 as const, axis: frame.height, dim: frame.dims.height, crossIndex: 2 as const, crossDim: frame.dims.width, minSide: SIDE_HEIGHT_MIN, maxSide: SIDE_HEIGHT_MAX },
    { axisIndex: 2 as const, axis: frame.width, dim: frame.dims.width, crossIndex: 1 as const, crossDim: frame.dims.height, minSide: SIDE_WIDTH_MIN, maxSide: SIDE_WIDTH_MAX },
  ];

  const maxTiltCos = Math.cos((LAP_FLOOR_MAX_TILT_DEG * Math.PI) / 180);
  const steepTiltCos = Math.cos((LAP_FLOOR_STEEP_TILT_DEG * Math.PI) / 180);

  for (const face of faces) {
    if (face.kind !== "plane" || face.vertices.length < 2) continue;
    for (const side of sides) {
      const alignment = dot(face.normal, side.axis);
      // Botten får luta något (birdsmouth i platta delar) men inte mer.
      // Brantare lutning (branta OCC-birdsmouth) tillåts bara när snittet
      // lutar RENT i längdplanet — dvs saknar komponent längs tväraxeln.
      const crossAxis = side.crossIndex === 1 ? frame.height : frame.width;
      const cleanLongitudinal = Math.abs(dot(face.normal, crossAxis)) < LAP_FLOOR_CROSS_TILT_TOL;
      const floorCos = cleanLongitudinal ? steepTiltCos : maxTiltCos;
      if (Math.abs(alignment) < floorCos) continue;

      const locals = face.vertices.map((vertex) => toLocal(frame, vertex));
      const levels = locals.map((local) => local[side.axisIndex]);
      // Hela botten måste ligga inne i balken — annars är det en yttersida
      if (Math.min(...levels) < INSIDE_TOL || Math.max(...levels) > side.dim - INSIDE_TOL) continue;

      const lengthValues = locals.map((local) => local[0]);
      const crossValues = locals.map((local) => local[side.crossIndex]);
      const spanStart = Math.min(...lengthValues);
      const spanEnd = Math.max(...lengthValues);
      if (spanEnd - spanStart < 1) continue;

      const cross0 = Math.min(...crossValues);
      const cross1 = Math.max(...crossValues);
      const crossSpan = cross1 - cross0;
      if (extra && !face.hasInnerLoop && face.straightBoundary && Math.max(...levels) - Math.min(...levels) < SURFACE_TOL &&
          rectangular(locals, 0, side.crossIndex, spanStart, spanEnd, cross0, cross1)) {
        const max = alignment > 0;
        const depth = max ? side.dim - levels[0] : levels[0];
        extra.push(btlPocket(frame, side.crossIndex, max, spanStart, spanEnd, cross0, cross1, depth));
        spans.push([spanStart, spanEnd]);
        break;
      }
      // Nära full bredd (t.ex. topphak/tapp där bara ett litet hörn är
      // bortskuret av en separat operation) räknas som fullbreddsurtag.
      // Under ~85 % är det en verklig ficka vi inte kan uttrycka som Lap.
      if (crossSpan < side.crossDim * 0.85) {
        warnings.push(
          `${partName}: ficka/delbreddsurtag vid ${roundTo(spanStart, 1)}–${roundTo(spanEnd, 1)} mm (bredd ${roundTo(crossSpan, 0)}/${roundTo(side.crossDim, 0)}) konverterades inte`,
        );
        break;
      }

      if (extra && cleanLongitudinal && Math.abs(dot(face.normal, frame.length)) > 0.001) {
        const lap = btlSlopingLap(frame, face, faces, side.axisIndex);
        if (lap) {
          extra.push(lap);
          spans.push([spanStart, spanEnd]);
        } else {
          warnings.push(`${partName}: snett urtag vid ${roundTo(spanStart, 1)}–${roundTo(spanEnd, 1)} mm saknar verifierad avgränsning i STEP`);
        }
        break;
      }

      // Djupet mäts vid urtagets startkant (referenspunkten i BTL)
      const startIndex = lengthValues.indexOf(spanStart);
      const levelAtStart = levels[startIndex];

      // Öppningssidan avgörs av var balkens YTTERSIDA saknas över
      // urtagets spann: finns kantytan kvar är urtaget inte öppet åt
      // det hållet. (Ytnormaler och väggar är opålitliga — ändytor och
      // materialgränser förväxlas lätt med urtagsväggar.)
      const coverage = (atMax: boolean): number => {
        const targetLevel = atMax ? side.dim : 0;
        let covered = 0;
        for (const outer of faces) {
          if (outer === face || outer.kind !== "plane" || outer.vertices.length < 2) continue;
          if (Math.abs(dot(outer.normal, side.axis)) < maxTiltCos) continue;
          const outerLocals = outer.vertices.map((vertex) => toLocal(frame, vertex));
          if (!outerLocals.every((local) => Math.abs(local[side.axisIndex] - targetLevel) <= 1.5)) continue;
          const outerLengths = outerLocals.map((local) => local[0]);
          const overlap =
            Math.min(spanEnd, Math.max(...outerLengths)) - Math.max(spanStart, Math.min(...outerLengths));
          if (overlap > 0) covered += overlap;
        }
        return covered;
      };
      const coverMin = coverage(false);
      const coverMax = coverage(true);
      const spanLength = spanEnd - spanStart;
      // Tydlig skillnad i täckning → öppnar åt den sida som saknar
      // yttersida; annars faller vi tillbaka på bottnens normalriktning
      const openTowardMax =
        Math.abs(coverMin - coverMax) > spanLength * 0.2 ? coverMin > coverMax : alignment > 0;

      const depth = roundTo(openTowardMax ? side.dim - levelAtStart : levelAtStart, 3);

      // Bottens lutning längs balken → BTL P07 (90 = plan botten).
      // Teckenkonvention följer hsbCAD:s export: >90 när urtaget öppnar
      // bort från referenssidan (ClosedBirdsmouth), <90 mot den.
      const endIndex = lengthValues.indexOf(spanEnd);
      const tiltDeg = (Math.atan2(levels[endIndex] - levelAtStart, spanEnd - spanStart) * 180) / Math.PI;
      const inclination = roundTo(openTowardMax ? 90 + tiltDeg : 90 - tiltDeg, 2);

      ops.push({
        type: "Lap",
        referenceSide: openTowardMax ? side.maxSide : side.minSide,
        lengthMeas: roundTo((spanStart + spanEnd) / 2, 3),
        crossMeas1: depth,
        crossMeas2: roundTo(side.crossDim / 2, 3),
        angle: 90,
        bevel: 0,
        rotation: 0,
        length: roundTo(spanEnd - spanStart, 3),
        lengthOrientation: "Center",
        depth,
        inclination,
      });
      spans.push([spanStart, spanEnd]);
      break;
    }
  }
  return { ops, spans };
}

/**
 * Snedskurna tapptoppar/spetsar: planytor som lutar i tvärled (två
 * betydande tvärkomponenter, liten längdkomponent) inne i ett
 * längd-delspann. Motsvarar hsbCAD:s vinklade LapJoint (P08 = vinkeln).
 * Kompletterar det platta huvudhaket så en tapp får både sitt raka
 * urtag och sin sneda topp.
 */
function detectAngledCuts(frame: Frame, faces: Face[]): Lap[] {
  const ops: Lap[] = [];
  const dominants = [
    { index: 1 as const, axis: frame.height, dim: frame.dims.height, otherDim: frame.dims.width, minSide: SIDE_HEIGHT_MIN, maxSide: SIDE_HEIGHT_MAX },
    { index: 2 as const, axis: frame.width, dim: frame.dims.width, otherDim: frame.dims.height, minSide: SIDE_WIDTH_MIN, maxSide: SIDE_WIDTH_MAX },
  ];

  for (const face of faces) {
    if (face.kind !== "plane" || face.vertices.length < 3) continue;
    const nL = Math.abs(dot(face.normal, frame.length));
    if (nL > 0.3) continue; // ändkap eller längdlutad — hanteras annorstädes

    const nH = dot(face.normal, frame.height);
    const nW = dot(face.normal, frame.width);
    const maxC = Math.max(Math.abs(nH), Math.abs(nW));
    const minC = Math.min(Math.abs(nH), Math.abs(nW));
    if (maxC > 0.985) continue; // axelriktad platt sida
    if (minC < 0.15) continue; // knappt lutad — inget snedurtag

    const dominant = Math.abs(nH) >= Math.abs(nW) ? dominants[0] : dominants[1];
    const dominantComp = dominant.index === 1 ? nH : nW;

    const locals = face.vertices.map((vertex) => toLocal(frame, vertex));
    const lengthValues = locals.map((local) => local[0]);
    const spanStart = Math.min(...lengthValues);
    const spanEnd = Math.max(...lengthValues);
    const spanLength = spanEnd - spanStart;
    if (spanLength < 5 || spanLength > frame.dims.length * 0.9) continue; // bara delspann (tapp)

    const domValues = locals.map((local) => local[dominant.index]);
    const towardMax = dominantComp > 0;
    const depth = roundTo(towardMax ? dominant.dim - Math.max(...domValues) : Math.min(...domValues), 3);
    if (depth < 0.5 || depth > dominant.dim * 0.5) continue; // orimligt snedurtagsdjup

    const sideAngle = roundTo((Math.atan2(minC, maxC) * 180) / Math.PI, 2);

    ops.push({
      type: "Lap",
      referenceSide: towardMax ? dominant.maxSide : dominant.minSide,
      lengthMeas: roundTo((spanStart + spanEnd) / 2, 3),
      crossMeas1: depth,
      crossMeas2: roundTo(dominant.otherDim / 2, 3),
      angle: 90,
      bevel: 0,
      rotation: 0,
      length: roundTo(spanLength, 3),
      lengthOrientation: "Center",
      depth,
      sideAngle,
    });
  }
  return ops;
}

function endCuts(
  frame: Frame,
  faces: Face[],
  warnings: string[],
  partName: string,
  lapSpans: [number, number][] = [],
  exact?: Map<1 | 2, BtlEndCut>,
): SawCut[] {
  interface Candidate {
    t: number;
    axisComp: number;
    heightComp: number;
    widthComp: number;
  }
  const candidates: Candidate[] = [];

  // Snittets läge mäts där snittplanet korsar balkens centrumlinje
  const center: Vec3 = [0, frame.dims.height / 2, frame.dims.width / 2];

  // Flacka ytor (mellan långsida och ändkap) som inte hör till ett
  // igenkänt urtag är oftast klyvningar eller långa snedkap — varna.
  let unconvertedSlanted = 0;
  for (const face of faces) {
    if (face.kind !== "plane") continue;
    if (exact?.get(1)?.faces.includes(face) || exact?.get(2)?.faces.includes(face)) continue;
    const axisComp = dot(face.normal, frame.length);
    if (Math.abs(axisComp) >= SIDE_FACE_TOL && Math.abs(axisComp) < END_FACE_TOL) {
      const lengthValues = face.vertices.map((vertex) => toLocal(frame, vertex)[0]);
      const inLapSpan =
        lengthValues.length > 0 &&
        lapSpans.some(
          ([spanStart, spanEnd]) =>
            Math.min(...lengthValues) >= spanStart - 1 && Math.max(...lengthValues) <= spanEnd + 1,
        );
      if (!inLapSpan) unconvertedSlanted++;
    }
  }
  if (unconvertedSlanted > 0) {
    warnings.push(
      `${partName}: ${unconvertedSlanted} flacka ytor konverterades inte (klyvning eller långt snedkap?) — komplettera för hand`,
    );
  }

  for (const face of faces) {
    if (face.kind !== "plane") continue;
    const axisComp = dot(face.normal, frame.length);
    // Ändkap måste vara ändlika — flackare ytor är urtagsbottnar eller
    // längsgående ytor och ska inte bli kap
    if (Math.abs(axisComp) < END_FACE_TOL) continue;

    const originLocal = toLocal(frame, face.origin);
    const normalLocal: Vec3 = [axisComp, dot(face.normal, frame.height), dot(face.normal, frame.width)];
    // Snittplanets skärning med centrumlinjen center + t·L̂
    candidates.push({
      t: dot(sub(originLocal, center), normalLocal) / normalLocal[0],
      axisComp,
      heightComp: normalLocal[1],
      widthComp: normalLocal[2],
    });
  }

  // Väggar i redan igenkända urtag ska inte räknas som ändytor.
  // Ytor vid själva balkänden (±1 mm) behålls alltid — de är riktiga ändkap.
  const relevant = candidates.filter((candidate) => {
    const atBeamEnd = Math.abs(candidate.t) <= 1 || Math.abs(candidate.t - frame.dims.length) <= 1;
    if (atBeamEnd) return true;
    return !lapSpans.some(([spanStart, spanEnd]) => candidate.t >= spanStart - 1 && candidate.t <= spanEnd + 1);
  });

  // Klassa efter läge, inte normalriktning — vissa filer har inåtriktade normaler
  const mid = frame.dims.length / 2;
  const startCandidates = relevant.filter((candidate) => candidate.t <= mid);
  const endCandidates = relevant.filter((candidate) => candidate.t > mid);

  function pickCut(picked: Candidate[], pickMin: boolean, fallbackT: number, label: string): SawCut {
    const endPosition = pickMin ? 0 : frame.dims.length;
    let candidates = picked;
    // Hittades ingen ändyta i den filtrerade uppsättningen (den riktiga
    // ändytan lutade och fastnade i ett urtagsspann) — återvinn den
    // närmaste ändlika ytan på den halvan i stället för att hitta på ett
    // rakt kap. Ett fabricerat 90°-kap är fel när änden faktiskt lutar.
    let reclaimed = false;
    if (candidates.length === 0) {
      const half = allInCone.filter((candidate) => (pickMin ? candidate.t <= mid : candidate.t > mid));
      if (half.length > 0) {
        candidates = half;
        reclaimed = true;
      }
    }
    if (candidates.length === 0) {
      warnings.push(`${partName}: ingen ändyta hittades vid ${label} — vinkelrätt kap antaget`);
    } else if (!reclaimed && candidates.length > 1) {
      warnings.push(
        `${partName}: ${candidates.length} ytor pekar mot ${label} — övriga kan vara urtag som inte konverterats`,
      );
    }
    // Kapet närmast änden är det riktiga ändkapet — övriga är urtagsväggar
    const chosen =
      candidates.length === 0
        ? undefined
        : candidates.reduce((best, candidate) =>
            Math.abs(candidate.t - endPosition) < Math.abs(best.t - endPosition) ? candidate : best,
          );

    const angle = chosen ? roundTo((Math.atan2(Math.abs(chosen.axisComp), Math.abs(chosen.widthComp)) * 180) / Math.PI, 2) : 90;
    const bevel = chosen ? roundTo((Math.atan2(Math.abs(chosen.axisComp), Math.abs(chosen.heightComp)) * 180) / Math.PI, 2) : 90;
    return {
      type: "SawCut",
      referenceSide: 3,
      lengthMeas: roundTo(chosen?.t ?? fallbackT, 3),
      crossMeas1: roundTo(frame.dims.height / 2, 3),
      crossMeas2: roundTo(frame.dims.width / 2, 3),
      orientation: pickMin ? "Right" : "Left",
      angle,
      bevel,
    };
  }

  const allInCone = candidates;
  return [
    ...(!exact?.has(2) ? [pickCut(startCandidates, true, 0, "starten")] : []),
    ...(!exact?.has(1) ? [pickCut(endCandidates, false, frame.dims.length, "slutet")] : []),
  ];
}

function drillings(frame: Frame, faces: Face[], warnings: string[], partName: string): Drilling[] {
  // Slå ihop cylinderytor som beskriver samma hål (t.ex. två halvcylindrar)
  interface HoleGroup {
    key: string;
    axis: Vec3;
    anchor: Vec3;
    radius: number;
    vertices: Vec3[];
  }
  const groups = new Map<string, HoleGroup>();

  for (const face of faces) {
    if (face.kind !== "cylinder") continue;
    const axis = canonical(face.axis);
    const anchor = sub(face.origin, scale(axis, dot(face.origin, axis)));
    const key = [
      face.radius.toFixed(3),
      ...axis.map((component) => component.toFixed(4)),
      ...anchor.map((component) => component.toFixed(2)),
    ].join("|");
    const group = groups.get(key);
    if (group) group.vertices.push(...face.vertices);
    else groups.set(key, { key, axis, anchor: face.origin, radius: face.radius, vertices: [...face.vertices] });
  }

  const result: Drilling[] = [];
  for (const group of groups.values()) {
    const alongHeight = Math.abs(dot(group.axis, frame.height)) > PARALLEL_TOL;
    const alongWidth = Math.abs(dot(group.axis, frame.width)) > PARALLEL_TOL;
    if (!alongHeight && !alongWidth) {
      warnings.push(
        `${partName}: cylinder Ø${roundTo(group.radius * 2, 1)} är inte vinkelrät mot balkaxeln — hoppas över`,
      );
      continue;
    }

    const anchorLocal = toLocal(frame, group.anchor);
    const thickness = alongHeight ? frame.dims.height : frame.dims.width;
    let holeDepth = 0;
    if (group.vertices.length > 0) {
      const depthValues = group.vertices.map((vertex) => toLocal(frame, vertex)[alongHeight ? 1 : 2]);
      const span = Math.max(...depthValues) - Math.min(...depthValues);
      holeDepth = span >= thickness - 0.01 ? 0 : roundTo(span, 3);
    }

    result.push({
      type: "Drilling",
      // Sida 3 = borrning i höjdled, sida 2 = i breddled. Verifiera mot
      // maskinuppställningen innan skarp körning.
      referenceSide: alongHeight ? 3 : 2,
      lengthMeas: roundTo(anchorLocal[0], 3),
      crossMeas1: roundTo(alongHeight ? anchorLocal[2] : anchorLocal[1], 3),
      crossMeas2: 0,
      bevel: 0,
      angle: 0,
      drillDiam: roundTo(group.radius * 2, 3),
      holeDepth,
      countersinkDiam: 0,
      countersinkDepth: 0,
      splinterFree: "sfNone",
    });
  }
  return result.sort((a, b) => a.lengthMeas - b.lengthMeas);
}

function productNameForRepresentation(file: StepFile, representationId: number): string | undefined {
  for (const sdr of file.byType("SHAPE_DEFINITION_REPRESENTATION")) {
    if (!isRef(sdr.args[1]) || sdr.args[1].ref !== representationId) continue;
    try {
      const propertyDefinition = file.deref(sdr.args[0]);
      const productDefinition = file.deref(propertyDefinition.args[2]);
      const formation = file.deref(productDefinition.args[2]);
      const product = file.deref(formation.args[2]);
      const name = product.args[0] || product.args[1];
      if (typeof name === "string" && name.trim() !== "") return name.trim();
    } catch {
      // ofullständig produktkedja — prova nästa
    }
  }
  return undefined;
}

function solidName(file: StepFile, solid: StepInstance, index: number): string {
  // Solid → representation(er) → produkt. I assemblies kopplas solidens
  // representation till produktens via SHAPE_REPRESENTATION_RELATIONSHIP;
  // sökningen görs nivåvis så att närmaste (mest specifika) produkt vinner.
  let level = new Set<number>();
  for (const repType of ["ADVANCED_BREP_SHAPE_REPRESENTATION", "SHAPE_REPRESENTATION"]) {
    for (const representation of file.byType(repType)) {
      const items = Array.isArray(representation.args[1]) ? representation.args[1] : [];
      if (items.some((item) => isRef(item) && item.ref === solid.id)) level.add(representation.id);
    }
  }

  const visited = new Set<number>();
  for (let hops = 0; hops < 5 && level.size > 0; hops++) {
    for (const representationId of level) {
      const name = productNameForRepresentation(file, representationId);
      if (name) return name;
    }
    for (const id of level) visited.add(id);

    const next = new Set<number>();
    for (const relationship of file.byType("SHAPE_REPRESENTATION_RELATIONSHIP")) {
      for (const record of relationship.records) {
        const a = record.args[2];
        const b = record.args[3];
        if (!isRef(a) || !isRef(b)) continue;
        if (level.has(a.ref) && !visited.has(b.ref)) next.add(b.ref);
        if (level.has(b.ref) && !visited.has(a.ref)) next.add(a.ref);
      }
    }
    level = next;
  }

  const products = file.byType("PRODUCT");
  if (products.length === 1 && typeof products[0].args[0] === "string" && products[0].args[0].trim() !== "") {
    return (products[0].args[0] as string).trim();
  }
  return `Del ${index + 1}`;
}

function outerFaces(file: StepFile, solid: StepInstance, unitScale: number): Face[] {
  const shell = file.deref(solid.args[1]);
  return asList(shell.args[1]).flatMap((ref) => {
    const face = readFace(file, ref, unitScale);
    return face ? [face] : [];
  });
}

function solidInstances(file: StepFile): StepInstance[] {
  return [...file.byType("MANIFOLD_SOLID_BREP"), ...file.byType("BREP_WITH_VOIDS")];
}

/** Soliden och koordinatomvandlingen som användes vid STEP-importen. */
export function stepPartFrame(file: StepFile, index: number): { solidId: number; name: string; toPart: (p: Vec3) => Vec3 } {
  const solid = solidInstances(file)[index];
  if (!solid) throw new Error("Delen finns inte i STEP-filen.");
  const frame = buildFrame(outerFaces(file, solid, file.lengthScale()));
  return { solidId: solid.id, name: solidName(file, solid, index), toPart: (p) => toLocal(frame, p) };
}

function convertSolid(file: StepFile, solid: StepInstance, index: number, unitScale: number, btl: boolean): {
  part: Part;
  warnings: string[];
  extra: BtlExtraProcess[];
} {
  const warnings: string[] = [];
  const name = solidName(file, solid, index);
  if (btl && solid.type === "BREP_WITH_VOIDS") {
    warnings.push(`${name}: inre hålrum i soliden ingår inte i bearbetningsplanen`);
  }

  const faces = outerFaces(file, solid, unitScale);

  const otherSurfaces = faces.filter((face): face is OtherFace => face.kind === "other");
  if (otherSurfaces.length > 0) {
    const types = [...new Set(otherSurfaces.map((face) => face.surfaceType))].join(", ");
    warnings.push(`${name}: ${otherSurfaces.length} ytor med ohanterad yttyp (${types}) ignorerades`);
  }

  const frame = buildFrame(faces);
  const extra: BtlExtraProcess[] = [];
  const laps = detectLaps(frame, faces, warnings, name, btl ? extra : undefined);
  const exact = btl ? btlEndCuts(frame, faces) : undefined;
  if (exact) extra.push(...[...exact.values()].map((e) => e.process));
  const angledCuts = detectAngledCuts(frame, faces);
  const operations: Operation[] = [
    ...endCuts(frame, faces, warnings, name, laps.spans, exact),
    ...laps.ops,
    ...angledCuts,
    ...drillings(frame, faces, warnings, name),
  ];

  const part: Part = {
    name,
    quantity: 1,
    unit: "",
    grade: "",
    profile: "",
    comments: "Importerad från STEP",
    dimension: `${roundTo(frame.dims.height, 1)}x${roundTo(frame.dims.width, 1)}`,
    length: roundTo(frame.dims.length, 3),
    height: roundTo(frame.dims.height, 3),
    width: roundTo(frame.dims.width, 3),
    operations,
  };
  return { part, warnings, extra };
}

export function stepToParts(step: string | StepFile, options: { btl?: boolean } = {}): StepImportResult {
  const file = typeof step === "string" ? parseStep(step) : step;
  const unitScale = file.lengthScale();

  const solids = solidInstances(file);
  if (solids.length === 0) throw new Error("Inga solider (MANIFOLD_SOLID_BREP) hittades i STEP-filen");

  const parts: Part[] = [];
  const warnings: string[] = [];
  const extraProcesses: BtlExtraProcess[][] = [];
  solids.forEach((solid, index) => {
    const converted = convertSolid(file, solid, index, unitScale, options.btl === true);
    parts.push(converted.part);
    warnings.push(...converted.warnings);
    extraProcesses.push(converted.extra);
  });
  return options.btl ? { parts, warnings, extraProcesses } : { parts, warnings };
}
