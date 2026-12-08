import initOpenCascade from 'opencascade.js/dist/node.js';
import type { OpenCascadeInstance, TopAbs_ShapeEnum } from 'opencascade.js/dist/opencascade.full.js';
import { parseStep } from '../../bvx-generator/server/step/parser.ts';
import { stepPartFrame } from '../../bvx-generator/server/step/solidToTimber.ts';
import type { Vek3 } from '../job/del.ts';
import type { StepFacit } from './step-facit.ts';

export type StepModellSvar = { ok: true; trianglar: number[] } | { ok: false; fel: string };

let cad: Promise<OpenCascadeInstance> | undefined;

export async function lasStepModell(fil: string, del: number, facit?: StepFacit): Promise<Extract<StepModellSvar, { ok: true }>> {
  const { solidId, name, toPart } = stepPartFrame(parseStep(fil), del);
  const referens = facit?.delar.get(name);
  const oc = await (cad ??= initOpenCascade());
  oc.FS.writeFile('/modell.step', fil);
  const lasare = new oc.STEPControl_Reader_1();
  if (lasare.ReadFile('/modell.step') !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
    throw new Error('CAD-kärnan kunde inte läsa STEP-filen.');
  }
  const modell = lasare.StepModel().get();
  const rank = modell.NextNumberForLabel(`#${solidId}`, 0, true);
  if (!rank || !lasare.TransferOne(rank, new oc.Message_ProgressRange_1())) {
    throw new Error('CAD-kärnan kunde inte öppna den valda soliden.');
  }
  const form = lasare.Shape(lasare.NbShapes());
  new oc.BRepMesh_IncrementalMesh_2(form, 0.25, false, 0.35, false).delete();
  const ansikten = new oc.TopExp_Explorer_2(form, oc.TopAbs_ShapeEnum.TopAbs_FACE as TopAbs_ShapeEnum, oc.TopAbs_ShapeEnum.TopAbs_SHAPE as TopAbs_ShapeEnum);
  const trianglar: number[] = [];
  for (; ansikten.More(); ansikten.Next()) {
    const yta = oc.TopoDS.Face_1(ansikten.Current());
    const lage = new oc.TopLoc_Location_1();
    const handtag = oc.BRep_Tool.Triangulation(yta, lage, 0);
    if (handtag.IsNull()) continue;
    const hag = handtag.get();
    const transform = lage.Transformation();
    const noder: Readonly<Vek3>[] = [];
    for (let i = 1; i <= hag.NbNodes(); i++) {
      const nod = hag.Node(i);
      nod.Transform(transform);
      const p = toPart([nod.X(), nod.Y(), nod.Z()]);
      noder.push(referens ? referens.axlar.map((axel, j) => axel > 0 ? p[axel - 1] : referens.matt[j] - p[-axel - 1]) as Vek3 : p);
      nod.delete();
    }
    const omvand = yta.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    for (let i = 1; i <= hag.NbTriangles(); i++) {
      const tri = hag.Triangle(i);
      const ordning = omvand ? [1, 3, 2] : [1, 2, 3];
      for (const n of ordning) {
        for (const x of noder[tri.Value(n) - 1]) trianglar.push(Math.round(x * 1000) / 1000);
      }
      tri.delete();
    }
    transform.delete();
    handtag.delete();
    lage.delete();
    yta.delete();
  }
  if (!trianglar.length) throw new Error('Delen innehåller inga visningsbara CAD-ytor.');
  return { ok: true, trianglar };
}
