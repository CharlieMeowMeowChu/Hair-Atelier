import { createDemoHairState } from '../src/hair-core';
import { visibleHairSamples } from '../src/visible-hair';
import { demoEarMesh, earPenetrationRanges } from './ear-mesh-diagnostic';

// Diagnostic of the current demo, not the user's saved or live hairstyle.
// The centreline is tested against the faceted ear mesh, not the ribbon area.
const head = { center: [0, 0, 0] as const, radii: [0.22, 0.2464, 0.2024] as const, clearance: 0.018 };
const ears = [demoEarMesh('left'), demoEarMesh('right')];
for (const strand of createDemoHairState().strands) {
  const samples = visibleHairSamples(strand, head);
  console.log(JSON.stringify({
    strand: strand.id,
    visibleLengthMeters: strand.length,
    ears: Object.fromEntries(ears.map((ear) => [ear.side, earPenetrationRanges(samples, ear)])),
  }));
}
