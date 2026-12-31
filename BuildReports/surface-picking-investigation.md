# Surface picking investigation

Baseline: `8b98a94` on `fix/idempotent-recurl`. This is an investigation, not a production fix or a device acceptance result.

## Reproduction

- In the default hairstyle, front view, select the scissors. With a 430 × 932 Chromium viewport and a 400 × 460 canvas at (15, 97), hover at approximately (191.322, 220.914) CSS pixels.
- The existing app reports strand B and a cut length of 8.0 cm. An independent ray test against the actual clipped, displayed ribbon triangles, including head and ear occlusion, identifies strand B at material coordinate approximately 1.65 cm at the same ray. This is a single reproducible case, not an estimate of failure frequency.
- The existing picker uses an invisible line and a touch tolerance. After collision projection, multiple parts of that line may overlap in screen space; the line hit need not represent the visible ribbon triangle.

## Candidate and verification

A local, uncommitted prototype attached material coordinates to clipped ribbon vertices and interpolated the coordinate of a visible triangle hit. It changed the above browser result from 8.0 cm to 1.7 cm. The candidate passed 255 unit tests, the build, service worker and PWA checks, and zero-root/grow browser checks. The JavaScript bundle reached 153,600 bytes gzip, exactly the existing 150 KiB limit.

**FAIL:** `npm run check:cut-target` reported that a D-strand cut changed from a 9.0 cm preview to 8.0 cm when the pointer swept away. The candidate also changes how a narrow surface hit competes with the wider line tolerance. Therefore the candidate was not retained as production code and the original picker remains unchanged. The scalp-intersection fix and curl length preservation are separate outstanding issues.

Next: reproduce and resolve the surface-to-tolerance transition, explicitly test overlap, head/ear visibility and zero-root depth competition, then measure the sweep hot path and bundle size. Re-run the cut/clip preview and release-confirmation browser checks before proposing a production change. iPhone and iPad testing remains pending.

## Follow-up: touch tolerance and self-overlap

**PASS (diagnostic):** `src/touch-pick-ambiguity.test.ts` captures two competing requirements using Three.js ray intersections. On a straight guide, sorting all tolerance hits by depth can choose a point 10 mm away along the guide even though another candidate is closer to the touch ray. On a folded guide, two *adjacent* segments can be 50 mm apart in depth while the rear segment is closer to the ray. Grouping adjacent segments and always choosing the nearest to the touch therefore cannot preserve front-to-back selection in general. Each candidate also needs head/ear occlusion handling.

**FAIL (candidate):** A local prototype choosing the nearest segment per strand passed the existing desktop Chromium cut-target smoke, but failed the folded-guide counterexample and exceeded the existing gzip budget by 44 bytes. It was not retained in application code. Earlier concurrent Chromium runs timed out during startup under load; the later single-browser cut-target run completed. No device performance or touch acceptance is implied.

Next: design a tolerance policy that handles the competing cases, including self-overlap and cut-edge precision, without exceeding the existing size budget. Keep both ambiguity cases when validating it; do not treat the passing cut-target smoke as proof of correctness.

## Clipped-surface coordinate foundation

`buildVisibleRibbon` can now optionally return one Float64 material coordinate per actual emitted vertex. The default rendering call does not retain a coordinate array; enabling it preserves the same Float32 positions and indices. The surface-coordinate helper interpolates the values using Three.js triangle barycentrics and clamps numeric edge error to the triangle's material-coordinate range.

**PASS (unit/build):** `npm run check` passed 259 unit tests, PWA/service-worker checks, production build and the existing bundle budget (153,265 / 153,600 bytes gzip). Tests cover clipped edges, exact sample boundaries, narrow seams, zero-length, rotated and back-facing geometry, invalid intersection data, and the previously observed B-strand surface at 16.5 mm.

**PASS (desktop Chromium):** `npm run check:browser` passed the existing browser smoke, including canvas, rotation, multi-touch gestures, cut-release sweep, local persistence and offline reload. This uses emulated layouts and does not establish iPhone/iPad behavior or performance.

This foundation is not yet connected to interactive picking. The original erroneous picking behavior, tolerance policy, curl length preservation, and mobile-device verification remain open. A separately explored candidate-projection approach also needs to handle side-on ribbons, locally visible edges and sweep cost before it can be proposed for use.

## Direct visible-surface hit

`visibleSurfaceHit` now finds the first ribbon triangle on the exact pointer ray, checks head/ear obstruction on that ray, and maps the actual triangle hit to its material coordinate. A front triangle with missing or invalid coordinate data returns `blocked` rather than exposing a rear triangle. This helper assumes the caller supplies all visible ribbons; it does not implement touch-radius selection or zero-length roots.

**PASS (automated):** the direct-hit tests cover same-strand overlap, head occlusion, a partially covered triangle with a visible edge, invalid front geometry, and the default B-strand 16.5 mm case. `npm run check` passed 262 tests and the bundle budget (153,265 / 153,600 bytes gzip); after adding the partial-occlusion and same-mesh overlap fixtures, the two affected suites passed all 8 tests.

The interactive picker has not been changed: mixing this exact hit with the old line-tolerance fallback previously caused the 9 cm to 8 cm preview jump. Touch-radius picking must still use visible surfaces, including partially occluded edges, and compete with zero-length roots. A depth/ID buffer is a possible approach, not an established solution; device performance, screen-space resolution and WebGL readback require validation. No mobile testing or game acceptance is claimed.

## Offscreen picking-buffer experiment

`npm run diagnose:pick-buffer` runs an isolated desktop Chromium WebGL experiment against the real ribbon geometry. Its RGBA8 pixel scanner selects the nearest nonzero opaque ID within a circular CSS-pixel radius, accounting for WebGL's bottom-up rows and independent horizontal/vertical scales. It is not connected to gameplay.

**PASS (desktop Chromium / SwiftShader):** depth-tested overlapping front and back surfaces produced the expected front ID, opaque black head proxy and exposed rear ID. Linear RGB ID `[1, 2, 3, 255]` survived the render/readback round trip and decoded as `197121`. Scanner unit tests include 150 independently searched viewport configurations.

**LIMITATION:** on a 400 × 460, DPR 1 target, the selected pixel centre for the previously observed B-strand point mapped to approximately 21.10 mm, whereas the exact pointer ray maps to 16.5 mm. The exact pointer ray must therefore take priority over a pixel-centre fallback. An experimental 0.04-pixel-wide surface produced no fragments in this run, so this resolution cannot guarantee detection of every visible geometric feature. Five illustrative render/read measurements varied up to 60.8 ms on this desktop software renderer; this is too small a sample for a performance conclusion and says nothing about iPhone/iPad.

The experiment is not an accepted picker: pixel quantization, subpixel hair, zero-length roots, preview consistency, memory, real-device frame time and WebGL context lifecycle remain unverified. Do not replace the existing gameplay picker on the basis of these results.

**Follow-up (desktop Chromium):** the same diagnostic now also invokes `visibleSurfaceHit` using the original pointer ray and asserts that the B-strand coordinate is approximately 16.5 mm. In the same run, the nearby pixel-centre ray still produced 21.10 mm. This confirms the exact-ray path avoids this quantization error in the diagnostic; it does not resolve tolerance picking or change gameplay.
