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
