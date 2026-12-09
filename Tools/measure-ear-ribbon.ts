import { createDemoHairState } from '../src/hair-core';
import { fullHairSamples } from '../src/visible-hair';
import { buildVisibleRibbon } from '../src/visible-ribbon';
import { demoEarMesh } from './ear-mesh-diagnostic';
import { measureEarRibbon } from './ear-ribbon-diagnostic';

// Current static demo only; not the user's saved hair, a visual exposure
// calculation, iOS device test, or general non-convex collision algorithm.
const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const ears = [demoEarMesh('left'), demoEarMesh('right')];
for (const strand of createDemoHairState().strands) {
  const samples = fullHairSamples(strand, head);
  const ribbon = buildVisibleRibbon(samples, strand.length, 0.006, head);
  for (const ear of ears) {
    const result = measureEarRibbon(ribbon, ear);
    console.log(JSON.stringify({ strand: strand.id, ear: ear.side,
      intersectingTriangles: result.intersectingTriangles,
      summedInsideAreaSquareMillimeters: result.summedInsideAreaSquareMeters * 1_000_000 }));
  }
}
