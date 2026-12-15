import {
  BufferAttribute, BufferGeometry, CircleGeometry, Color, DoubleSide, Group, HemisphereLight, Line, LineBasicMaterial, MathUtils,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Raycaster, RingGeometry, Scene, SphereGeometry,
  TorusGeometry, Vector2, Vector3, WebGLRenderer, type Vector3Tuple,
} from 'three';
import './style.css';
import { createDemoHairState, cutLengthAt, HairEditor, parseEditorHistory, parseHairState, type HairState, type Vec3 } from './hair-core';
import { assessActionIntent } from './constraint-graph';
import { curlDirectionFromDrag, hasExceededDragThreshold } from './input-gesture';
import { projectPointToArcSegment } from './line-arc';
import { RecentMeasurements } from './performance-metrics';
import { buildVisibleRibbon } from './visible-ribbon';
import { fullHairSamples, visibleHairSamples, visibleTailIsCollapsed } from './visible-hair';
import {
  legacyLocalStorageKeys, legacySnapshotMatches, makeLegacyGuard, readEditorHistory, snapshotLegacyLocalStorage,
  StorageConflictError, writeEditorHistory, type LegacyLocalGuard, type StorageToken,
} from './indexeddb-storage';
import { SaveQueue } from './save-queue';
import { freeCurlInterval } from './curl-target';
import { effectiveCurlIntervals } from './arc-boundaries';
import { growthMessage } from './growth-message';
import { nearestVisibleHairHit } from './occlusion';
import { zeroRootHits } from './zero-root-pick';
import { clipSweepToBounds, sweepStepPixels } from './sweep-sampling';
import { coalescedSweepPoints } from './coalesced-sweep';
import { panCamera, type PanPosition } from './camera-pan';
import { canRenderHistory } from './runtime-budget';
import { monitorOfflineStatus } from './offline-status';
import { readConflictBackup, type ConflictBackup } from './conflict-backup';
import { enumerateRecoveryCandidates, listRecoveryArchives, resolveConflict, type RecoveryCandidate } from './conflict-recovery';
import { enableStartupBackup } from './startup-backup';
import { applySafeEdit } from './safe-edit';

function startApp(): void {
  const stage = document.querySelector<HTMLElement>('#stage');
  const status = document.querySelector<HTMLElement>('#status');
  if (!stage || !status) throw new Error('Required UI is missing');
  const gameStage: HTMLElement = stage;
  const appStatus: HTMLElement = status;
  // Do not let a new interaction replace a saved hairstyle before the initial
  // asynchronous IndexedDB read has completed.
  let storageInitialized = false;
  let backupPreparing = false;
  let recoveryActive = false;
  let recoveryBusy = false;
  let recoverySession = 0;
  let memoryHasMeaningfulState = false;
  let manualLoadInProgress = false;
  let graphicsState: 'ready' | 'lost' | 'restoring' = 'ready';
  let graphicsGeneration = 0;
  let pendingSweepReady = false;
  let sweepPreviewRevision = 0;
  let shownSweepPreview: { gesture: SweepGesture; key: string; editor: HairEditor; revision: number } | undefined;
  // Initialised before WebGL setup can return early; storage listeners remain
  // active even if the renderer cannot be constructed.
  let pendingSweep: PendingSweep | undefined;
  const initialControls = [...document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')]
    .map((control) => ({ control, disabled: control.disabled }));
  function syncControls(): void {
    const backupAvailable = Boolean(document.querySelector('#backup-conflict:not([hidden]), #backup-dialog[open]'));
    for (const { control, disabled } of initialControls) {
      // Saving an already completed hairstyle remains available during loss.
      const safeDuringLoss = control.id === 'save' || control.id === 'cancel-recovery' || (backupAvailable && (control.id === 'backup-conflict' || Boolean(control.closest('#backup-dialog'))));
      const selectedRecovery = Boolean(document.querySelector<HTMLInputElement>('input[name="recovery-source"]:checked'));
      control.disabled = disabled || !storageInitialized || (graphicsState !== 'ready' && !safeDuringLoss) ||
        (control.id === 'confirm-sweep' && !pendingSweepReady) ||
        (control.id === 'prepare-conflict-backup' && backupPreparing) ||
        (control.id === 'open-recovery' && manualLoadInProgress) ||
        (recoveryActive && !control.closest('#recovery-dialog')) ||
        (recoveryBusy && Boolean(control.closest('#recovery-dialog'))) ||
        (control.id === 'confirm-recovery' && (!recoveryActive || !selectedRecovery || Boolean(document.querySelector<HTMLFieldSetElement>('#recovery-candidates')?.disabled)));
    }
  }
  syncControls();
  const storageWarning = document.querySelector<HTMLElement>('#storage-warning');
  const backupButton = document.querySelector<HTMLButtonElement>('#backup-conflict');
  const renderWarning = document.querySelector<HTMLElement>('#render-warning');
  const contextWarning = document.querySelector<HTMLElement>('#context-warning');
  const contextWarningText = document.querySelector<HTMLElement>('#context-warning-text');
  function showStorageWarning(message: string): void {
    if (!storageWarning) return;
    storageWarning.textContent = message;
    storageWarning.hidden = false;
    if (backupButton) backupButton.hidden = false;
    syncControls();
  }
  function clearStorageWarning(): void {
    if (storageWarning) storageWarning.hidden = true;
    if (backupButton) backupButton.hidden = true;
  }
  const metrics = {
    selected: document.querySelector<HTMLElement>('#metric-selected'),
    length: document.querySelector<HTMLElement>('#metric-length'),
    curl: document.querySelector<HTMLElement>('#metric-curl'),
    cut: document.querySelector<HTMLElement>('#metric-cut'),
    mesh: document.querySelector<HTMLElement>('#metric-mesh'),
    render: document.querySelector<HTMLElement>('#metric-render'),
  };

  let storageProtected = false;
  // Only a transient read failure may later be cleared by proving every
  // source absent. Corruption and observed conflicts require recovery instead.
  let emptyReadRecoveryEligible = false;
  let storageToken: StorageToken = { current: undefined, legacy: undefined };
  let storageConflict = false;
  let hasUnsavedChanges = false;
  let finishInitialStorageRead!: () => void;
  const initialStorageRead = new Promise<void>((resolve) => { finishInitialStorageRead = resolve; });
  const saveQueue = new SaveQueue();
  function protectLegacyConflict(): void {
    if (pendingSweep) cancelActiveGesture();
    storageProtected = true;
    emptyReadRecoveryEligible = false;
    storageConflict = true;
    showStorageWarning('無法確認舊版存檔與目前存檔是否一致，已暫停儲存以保護資料。');
  }
  function legacyGuardIsCurrent(guard: LegacyLocalGuard | undefined): boolean {
    if (!guard || legacySnapshotMatches(guard)) return true;
    protectLegacyConflict();
    return false;
  }
  function checkActiveLegacyGuard(): void { legacyGuardIsCurrent(storageToken.localGuard); }
  window.addEventListener('storage', (event) => {
    if (event.key === null || legacyLocalStorageKeys.some((key) => key === event.key)) checkActiveLegacyGuard();
  });
  window.addEventListener('pageshow', checkActiveLegacyGuard);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkActiveLegacyGuard(); });
  function persistEditorHistory(candidate: HairEditor): Promise<boolean> {
    if (!storageInitialized) return Promise.resolve(false);
    hasUnsavedChanges = true;
    const result = saveQueue.save(JSON.stringify(candidate.exportHistory()), async (snapshot) => {
      await initialStorageRead;
      if (storageProtected) throw new Error('Existing storage is protected');
      if (!legacyGuardIsCurrent(storageToken.localGuard)) throw new StorageConflictError('Legacy storage changed');
      try {
        const prior = storageToken;
        await writeEditorHistory(snapshot, prior);
        const localGuard = prior.localGuard ? { ...prior.localGuard, persisted: true } : undefined;
        storageToken = { current: snapshot, legacy: undefined, localGuard };
        // The old page can still write localStorage while IndexedDB commits.
        // The persisted fingerprint also protects subsequent reloads.
        if (!legacyGuardIsCurrent(localGuard)) throw new StorageConflictError('Legacy storage changed during save');
      } catch (error) {
        if (error instanceof StorageConflictError) {
          storageConflict = true;
          legacyGuardIsCurrent(storageToken.localGuard);
        }
        throw error;
      }
    });
    const revision = saveQueue.revision;
    return result.then((saved) => {
      if (revision === saveQueue.revision) hasUnsavedChanges = !saved;
      if (!saved && storageProtected && storageConflict) showStorageWarning('無法確認舊版存檔與目前存檔是否一致，已暫停儲存以保護資料。');
      else if (!saved) {
        if (storageConflict && pendingSweep) cancelActiveGesture();
        showStorageWarning(storageConflict ? '另一個分頁已更新存檔；目前操作未儲存，讀取存檔會取代目前操作。' : '儲存失敗，現有操作可能未保存。');
      }
      else if (!storageProtected) clearStorageWarning();
      return saved;
    });
  }
  async function loadPersistedEditor(): Promise<{ editor?: HairEditor; token: StorageToken } | undefined> {
    await saveQueue.settled();
    try {
      const read = await readEditorHistory();
      const stored = read.value;
      const indexedHistory = parseEditorHistory(stored ?? '');
      if (stored !== undefined && !indexedHistory) {
        storageProtected = true;
        emptyReadRecoveryEligible = false;
        appStatus.textContent = '本機存檔無法讀取；已暫停自動儲存以保護資料';
        showStorageWarning('本機存檔無法讀取，已暫停儲存以保護資料。');
        return undefined;
      }
      if (indexedHistory) {
        if (!canRenderHistory(indexedHistory)) {
          storageProtected = true;
          emptyReadRecoveryEligible = false;
          showStorageWarning('此樣板暫不能安全顯示存檔；已暫停儲存以保護資料。');
          return undefined;
        }
        let token = read.token;
        if (read.localDigest !== undefined) {
          const format = typeof read.localDigest === 'string' && read.localDigest.startsWith('raw:') ? 'raw'
            : typeof read.localDigest === 'string' && /^sha256-[0-9a-f]{64}$/.test(read.localDigest) ? 'sha256' : undefined;
          if (!format) {
            protectLegacyConflict();
            return undefined;
          }
          const localGuard = await makeLegacyGuard(snapshotLegacyLocalStorage(), true, format);
          if (localGuard.digest !== read.localDigest || !legacyGuardIsCurrent(localGuard)) {
            protectLegacyConflict();
            return undefined;
          }
          token = { ...token, localGuard };
        } else {
          // Observe future changes even for existing v4 saves without a marker;
          // their earlier localStorage history cannot be reconstructed here.
          token = { ...token, localGuard: await makeLegacyGuard(snapshotLegacyLocalStorage(), false) };
        }
        return { editor: new HairEditor(indexedHistory.current, indexedHistory), token };
      }
      const localGuard = await makeLegacyGuard(snapshotLegacyLocalStorage(), false);
      const token: StorageToken = { ...read.token, localGuard };
      for (let index = 0; index < 2; index += 1) {
        const raw = localGuard.snapshot[index];
        if (raw === null) continue;
        const history = parseEditorHistory(raw);
        if (!history) {
          storageProtected = true;
          emptyReadRecoveryEligible = false;
          showStorageWarning('舊存檔無法讀取，已暫停儲存以保護資料。');
          return undefined;
        }
        if (!canRenderHistory(history)) {
          storageProtected = true;
          emptyReadRecoveryEligible = false;
          showStorageWarning('此樣板暫不能安全顯示舊存檔；已暫停儲存以保護資料。');
          return undefined;
        }
        const restored = new HairEditor(history.current, history);
        return { editor: restored, token };
      }
      const rawLegacyState = localGuard.snapshot[2];
      if (rawLegacyState === null) return { token };
      const legacyState = parseHairState(rawLegacyState);
      if (!legacyState) {
        storageProtected = true;
        emptyReadRecoveryEligible = false;
        showStorageWarning('舊存檔無法讀取，已暫停儲存以保護資料。');
        return undefined;
      }
      const restored = new HairEditor(legacyState);
      if (!canRenderHistory(restored.exportHistory())) {
        storageProtected = true;
        emptyReadRecoveryEligible = false;
        showStorageWarning('此樣板暫不能安全顯示舊存檔；已暫停儲存以保護資料。');
        return undefined;
      }
      return { editor: restored, token };
    } catch {
      if (!storageProtected) emptyReadRecoveryEligible = true;
      storageProtected = true;
      appStatus.textContent = '本機儲存暫時無法讀取，已暫停儲存以保護資料';
      showStorageWarning('本機儲存暫時無法讀取，已暫停儲存以保護資料。');
      return undefined;
    }
  }
  function persistState(userEdit = true): Promise<boolean> {
    if (userEdit) memoryHasMeaningfulState = true;
    return persistEditorHistory(editor);
  }
  let editor = new HairEditor(createDemoHairState());
  function applyEdit<T>(operation: (candidate: HairEditor) => T, changed: (result: T) => boolean): T | undefined {
    const attempt = applySafeEdit(editor, operation, changed);
    if (!attempt.accepted) {
      appStatus.textContent = '髮型太複雜，暫時無法安全執行此操作；原髮型已保留';
      requestRender();
      return undefined;
    }
    editor = attempt.editor;
    return attempt.result;
  }
  const scene = new Scene();
  scene.background = new Color('#211c29');
  const camera = new PerspectiveCamera(35, 1, 0.01, 10);
  camera.position.set(0, 0.05, 1.35);
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch {
    appStatus.textContent = '3D 畫面暫時無法啟動';
    if (contextWarningText) contextWarningText.textContent = '3D 畫面暫時無法啟動，可以重新載入再試；亦可按「處理存檔」下載本機備份。本次啟動沒有改寫本機存檔。';
    if (contextWarning) contextWarning.hidden = false;
    const retry = document.querySelector<HTMLButtonElement>('#retry-graphics');
    if (retry) {
      retry.disabled = false;
      retry.hidden = false;
      retry.addEventListener('click', () => window.location.reload());
    }
    enableStartupBackup();
    return;
  }
  function graphicsAvailable(): boolean {
    return !recoveryActive && graphicsState === 'ready' && !renderer.getContext().isContextLost();
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight);
  stage.append(renderer.domElement);
  let renderPending = false;
  const renderMeasurements = new RecentMeasurements();
  function requestRender(): void {
    if (renderPending || graphicsState === 'lost') return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      if (graphicsState === 'lost' || renderer.getContext().isContextLost()) return;
      const startedAt = performance.now();
      try {
        renderer.render(scene, camera);
      } catch {
        graphicsState = 'lost';
        graphicsGeneration += 1;
        cancelActiveGesture();
        if (toolDrawer?.open) toolDrawer.close();
        if (contextWarningText) contextWarningText.textContent = '3D 畫面暫時無法顯示，已暫停操作；髮型資料仍保留。';
        if (contextWarning) contextWarning.hidden = false;
        syncControls();
        return;
      }
      if (renderer.getContext().isContextLost()) return;
      recordSuccessfulSweepRender();
      renderMeasurements.add(performance.now() - startedAt);
      if (metrics.render) metrics.render.textContent = renderMeasurements.p95 === undefined ? '—' : `${renderMeasurements.p95.toFixed(2)} ms`;
      if (graphicsState === 'restoring') {
        graphicsState = 'ready';
        if (contextWarning) contextWarning.hidden = true;
        syncControls();
      }
    });
  }

  scene.add(new HemisphereLight('#f4dffc', '#17141f', 2.2));
  const head = new Mesh(
    new SphereGeometry(0.22, 32, 24),
    new MeshStandardMaterial({ color: '#9a8b89', roughness: 0.72 }),
  );
  head.scale.set(1, 1.12, 0.92);
  const headRig = new Group();
  headRig.add(head);
  const earMaterial = new MeshStandardMaterial({ color: '#9a8b89', roughness: 0.72 });
  for (const side of [-1, 1]) {
    const ear = new Mesh(new SphereGeometry(0.045, 16, 12), earMaterial);
    ear.scale.set(0.62, 1, 0.5);
    ear.position.set(side * 0.218, 0.025, 0);
    headRig.add(ear);
  }
  scene.add(headRig);

  const hair = new Group();
  scene.add(hair);
  const tieMarkers = new Group();
  const tieMarkerGeometry = new TorusGeometry(0.025, 0.006, 8, 20);
  const tieMarkerMaterial = new MeshStandardMaterial({ color: '#f6a9be', roughness: 0.45 });
  const tieMarkerPool = new Map<string, Mesh>();
  hair.add(tieMarkers);
  const presetColors: Record<string, string> = { A: '#ff9c79', B: '#ffd66b', C: '#85d8ff', D: '#cb9dff' };
  function colorForStrand(id: string): string {
    const preset = presetColors[id];
    if (preset) return preset;
    const hue = [...id].reduce((hash, character) => (hash * 31 + character.codePointAt(0)!) >>> 0, 0) % 360;
    return `hsl(${hue} 78% 70%)`;
  }
  const hairLines = new Map<string, { line: Line; ribbon: Mesh; signature: string; renderBlocked: boolean }>();
  const guideRibbonWidthMeters = 0.006;
  // Mirrors the visible head mesh (sphere radius .22, scaled 1 / 1.12 / .92).
  // It is render-only: editor state keeps the physical rest centreline unchanged.
  const headCollider = { center: [0, 0, 0] as Vec3, radii: [0.22, 0.2464, 0.2024] as Vec3, clearance: 0.018 };
  type Tool = 'rotate' | 'select' | 'cut' | 'clip' | 'curl' | 'comb' | 'part' | 'tuck' | 'ponytail' | 'halfup' | 'pair' | 'braid' | 'sweep' | 'grow';
  type HairHit = { id: string; s: number; point: Vector3 };
  let tool: Tool = 'rotate';
  let selectedId: string | undefined;
  let selectedS: number | undefined;
  const selectedStrandIds = new Set<string>();
  let previewCutS: number | undefined;
  let meshUpdateMilliseconds = 0;
  let rebuiltStrandCount = 0;
  const raycaster = new Raycaster();
  raycaster.params.Line = { threshold: 0.014 };
  const cursor = new Mesh(
    new RingGeometry(0.012, 0.016, 20),
    new MeshBasicMaterial({ color: '#ffffff', side: DoubleSide }),
  );
  cursor.visible = false;
  scene.add(cursor);
  const scissorsCursor = new Group();
  const bladeGeometry = new BufferGeometry().setFromPoints([new Vector3(-0.028, -0.014, 0), new Vector3(0.028, 0.014, 0)]);
  const bladeMaterial = new LineBasicMaterial({ color: '#ffd2e0' });
  const bladeA = new Line(bladeGeometry, bladeMaterial);
  const bladeB = bladeA.clone();
  bladeB.rotation.z = Math.PI / 2;
  scissorsCursor.add(bladeA, bladeB, new Mesh(new CircleGeometry(0.006, 16), new MeshBasicMaterial({ color: '#ffffff' })));
  scissorsCursor.visible = false;
  scene.add(scissorsCursor);
  // Mark every pending cut, including targets no longer under the finger.
  const cutMarkerGeometry = new RingGeometry(0.012, 0.016, 20);
  const cutMarkerMaterial = new MeshBasicMaterial({ color: '#ffffff', side: DoubleSide, depthTest: false });
  const cutMarkers: Mesh[] = [];
  function hideCutMarkers(): void {
    for (const marker of cutMarkers) marker.visible = false;
    gameStage.removeAttribute('data-cut-preview');
  }

  function createRibbonGeometry(fullSamples: ReturnType<typeof fullHairSamples>, length: number): BufferGeometry {
    const data = buildVisibleRibbon(fullSamples, length, guideRibbonWidthMeters, headCollider);
    // An empty guide of zero length is valid; a positive-length strand with
    // no drawable surface must use the existing warning and picking guard.
    if (length > 0 && data.indices.length === 0) throw new Error('No drawable hair surface');
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
    geometry.setIndex(new BufferAttribute(data.indices, 1));
    geometry.computeBoundingSphere();
    return geometry;
  }

  function redraw(): void {
    const startedAt = performance.now();
    rebuiltStrandCount = 0;
    const state = editor.exportState();
    const activeIds = new Set(state.strands.map((strand) => strand.id));
    if (selectedId && !activeIds.has(selectedId)) {
      selectedS = undefined;
      previewCutS = undefined;
      cursor.visible = false;
      scissorsCursor.visible = false;
    }
    for (const [id, record] of hairLines) {
      if (activeIds.has(id)) continue;
      hair.remove(record.line, record.ribbon);
      record.line.geometry.dispose();
      (Array.isArray(record.line.material) ? record.line.material : [record.line.material]).forEach((material) => material.dispose());
      record.ribbon.geometry.dispose();
      (Array.isArray(record.ribbon.material) ? record.ribbon.material : [record.ribbon.material]).forEach((material) => material.dispose());
      hairLines.delete(id);
    }
    for (const strand of state.strands) {
      const signature = JSON.stringify(strand);
      const existing = hairLines.get(strand.id);
      if (existing?.signature === signature) continue;
      if (existing && selectedId === strand.id) {
        selectedS = undefined;
        previewCutS = undefined;
        cursor.visible = false;
        scissorsCursor.visible = false;
      }
      // A curl may mathematically pass through the head. Constrain only the
      // rendered/pickable centreline so the visual hair stays outside the skull.
      let geometry: BufferGeometry;
      let ribbonGeometry: BufferGeometry;
      let sampleS: number[] = [];
      let renderBlocked = false;
      try {
        const fullSamples = fullHairSamples(strand, headCollider);
        const renderedSamples = visibleHairSamples(strand, headCollider, fullSamples);
        if (visibleTailIsCollapsed(renderedSamples, strand.length)) throw new Error('Hair tail collapsed at the scalp');
        const renderedPoints = renderedSamples.map((sample) => sample.point);
        sampleS = renderedSamples.map((sample) => sample.s);
        ribbonGeometry = createRibbonGeometry(fullSamples, strand.length);
        geometry = new BufferGeometry().setFromPoints(renderedPoints.map(([x, y, z]) => new Vector3(x, y, z)));
      } catch {
        // Never replace a failed constrained path with unsafe hair geometry.
        // Keep the strand's authoritative data unchanged and exclude it from picking.
        renderBlocked = true;
        sampleS = [];
        geometry = new BufferGeometry();
        ribbonGeometry = new BufferGeometry();
      }
      if (existing) {
        existing.line.geometry.dispose();
        existing.line.geometry = geometry;
        existing.ribbon.geometry.dispose();
        existing.ribbon.geometry = ribbonGeometry;
        existing.line.userData = { strandId: strand.id, sampleS };
        existing.signature = signature;
        existing.renderBlocked = renderBlocked;
      } else {
        const material = new LineBasicMaterial({ color: colorForStrand(strand.id), linewidth: 1, transparent: true, opacity: 0, depthWrite: false });
        const line = new Line(geometry, material);
        line.userData = { strandId: strand.id, sampleS };
        const ribbon = new Mesh(ribbonGeometry, new MeshBasicMaterial({
          color: colorForStrand(strand.id), side: DoubleSide, transparent: false, opacity: 1, depthWrite: true,
        }));
        hair.add(line, ribbon);
        hairLines.set(strand.id, { line, ribbon, signature, renderBlocked });
      }
      const record = hairLines.get(strand.id)!;
      record.line.visible = !renderBlocked;
      record.ribbon.visible = !renderBlocked;
      (record.ribbon.material as MeshBasicMaterial).color.set(selectedStrandIds.has(strand.id) ? '#ffeaf1' : colorForStrand(strand.id));
      rebuiltStrandCount += 1;
    }
    if (renderWarning) {
      const blockedCount = [...hairLines.values()].filter((record) => record.renderBlocked).length;
      renderWarning.hidden = blockedCount === 0;
      renderWarning.textContent = blockedCount ? `有 ${blockedCount} 束頭髮暫時無法安全顯示，已隱藏；髮型資料仍保留。` : '';
    }
    const activeTies = [...new Map(state.strands.flatMap((strand) => strand.tie ? [[strand.tie.id, strand.tie] as const] : [])).values()];
    tieMarkerPool.forEach((marker) => { marker.visible = false; });
    for (const tie of activeTies) {
      let marker = tieMarkerPool.get(tie.id);
      if (!marker) {
        marker = new Mesh(tieMarkerGeometry, tieMarkerMaterial);
        marker.rotation.x = Math.PI / 2;
        tieMarkers.add(marker);
        tieMarkerPool.set(tie.id, marker);
      }
      marker.position.fromArray(tie.anchor);
      marker.visible = true;
    }
    const c = state.strands.find((strand) => strand.id === 'C');
    meshUpdateMilliseconds = performance.now() - startedAt;
    const summary = c ? `C：${Math.round(c.length * 100)} cm` : `髮束：${state.strands.length} 束`;
    appStatus.textContent = state.strands.length ? `${toolLabel(tool)} ｜ ${summary} ｜ Undo ${editor.canUndo ? '可用' : '未有操作'}` : '沒有髮束資料';
    updateOverlay();
    highlightHair();
    requestRender();
  }

  function updateOverlay(): void {
    const strand = editor.exportState().strands.find((item) => item.id === selectedId);
    const s = strand && selectedS !== undefined && selectedS >= 0 && selectedS <= strand.length ? selectedS : undefined;
    const curl = strand && s !== undefined ? effectiveCurlIntervals(strand).find(({ curl: segment }) =>
      s >= segment.startS && (s < segment.endS || (s === strand.length && s === segment.endS)))?.curl : undefined;
    if (metrics.selected) metrics.selected.textContent = strand?.id ?? '—';
    if (metrics.length) metrics.length.textContent = s === undefined ? '—' : `${(s * 100).toFixed(1)} cm`;
    if (metrics.curl) metrics.curl.textContent = curl ? `${(curl.radius * 100).toFixed(1)} / ${(curl.pitch * 100).toFixed(1)} cm` : '—';
    if (metrics.cut) metrics.cut.textContent = previewCutS === undefined ? '—' : `${(previewCutS * 100).toFixed(1)} cm`;
    if (metrics.mesh) metrics.mesh.textContent = `${meshUpdateMilliseconds.toFixed(2)} ms / ${rebuiltStrandCount}`;
  }

  function toolLabel(value: Tool): string {
    return ({ rotate: '單指旋轉，雙指移動畫面及縮放', select: '選取：點按髮束加入或移除', cut: '剪刀：拖過髮束後放手', clip: '電剪：拖掃髮束後放手', curl: '捲髮器：按住後向側拖', comb: '梳子：按住髮束拖動', part: '分界：在頭皮水平拖動', tuck: '夾耳後：點按髮束', ponytail: '馬尾：套用至選取組別', halfup: '公主頭：套用至選取組別', pair: '兩束綁：先選取兩束或以上，再點按髮束', braid: '三股辮：需要選取三束', sweep: '側撥：點按任一髮束', grow: '增髮：點按髮束' })[value];
  }

  interface PickContext { rect: DOMRect; lines: Line[]; cameraPosition: Vector3 }
  const pickPosition = new Vector2();
  const visibilityRaycaster = new Raycaster();
  function preparePickContext(): PickContext {
    raycaster.params.Line.threshold = MathUtils.clamp(0.014 * camera.position.z / 1.35, 0.01, 0.025);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    return {
      rect: renderer.domElement.getBoundingClientRect(),
      lines: [...hairLines.values()].filter((record) => !record.renderBlocked).map((record) => record.line),
      cameraPosition: camera.getWorldPosition(new Vector3()),
    };
  }
  function hitHair(clientX: number, clientY: number, context = preparePickContext()): HairHit | undefined {
    const { rect, lines, cameraPosition } = context;
    if (rect.width <= 0 || rect.height <= 0 || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return undefined;
    const x = ((clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pickPosition.set(x, y), camera);
    const candidates = raycaster.intersectObjects(lines, false);
    if (tool === 'grow') {
      // A legitimate zero-length strand has no line segment to raycast. Its
      // actual root competes with line hits at the same depth and is checked
      // against the same head/ear occlusion before it can be grown.
      candidates.push(...zeroRootHits(raycaster, lines));
      candidates.sort((a, b) => a.distance - b.distance);
    }
    const intersection = nearestVisibleHairHit(candidates, cameraPosition, headRig, visibilityRaycaster);
    if (!intersection) return undefined;
    const { strandId, sampleS } = intersection.object.userData as {
      strandId: string; sampleS: readonly number[];
    };
    const line = intersection.object as Line;
    const position = line.geometry.getAttribute('position');
    if (!position || !Array.isArray(sampleS)) return undefined;
    if (tool === 'grow' && sampleS.length === 1 && sampleS[0] === 0 && position.count === 1) {
      return { id: strandId, s: 0, point: intersection.point.clone() };
    }
    if (sampleS.length < 2) return undefined;
    const segmentIndex = Math.max(0, Math.min(intersection.index ?? 0, sampleS.length - 2));
    const start: Vector3Tuple = [position.getX(segmentIndex), position.getY(segmentIndex), position.getZ(segmentIndex)];
    const end: Vector3Tuple = [position.getX(segmentIndex + 1), position.getY(segmentIndex + 1), position.getZ(segmentIndex + 1)];
    const localPoint = line.worldToLocal(intersection.point.clone());
    const projection = projectPointToArcSegment([localPoint.x, localPoint.y, localPoint.z], {
      a: start, b: end, s0: sampleS[segmentIndex], s1: sampleS[segmentIndex + 1],
    });
    return {
      id: strandId,
      s: projection.s,
      point: line.localToWorld(new Vector3(...projection.point)),
    };
  }

  interface SweepContext { readonly pick: PickContext; readonly spacing: number }
  function prepareSweepContext(): SweepContext {
    const pick = preparePickContext();
    // Use the smallest expected screen-space target across the head and visible
    // strand range, rather than a fixed gap that can skip narrow targets.
    const radius = MathUtils.clamp(0.014 * camera.position.z / 1.35, 0.01, 0.025);
    const maxDistance = Math.max(0.01, ...pick.lines.map((line) => {
      const sphere = line.geometry.boundingSphere;
      if (!sphere) return 0;
      const center = sphere.center.clone().applyMatrix4(line.matrixWorld);
      return pick.cameraPosition.distanceTo(center) + sphere.radius * line.matrixWorld.getMaxScaleOnAxis();
    }));
    const spacing = sweepStepPixels(radius, renderer.domElement.clientHeight, MathUtils.degToRad(camera.fov), maxDistance);
    return { pick, spacing };
  }
  function sweepHits(fromX: number, fromY: number, toX: number, toY: number, context = prepareSweepContext()): HairHit[] {
    const clipped = clipSweepToBounds({ x: fromX, y: fromY }, { x: toX, y: toY }, context.pick.rect);
    if (!clipped) return [];
    const distance = Math.hypot(clipped.to.x - clipped.from.x, clipped.to.y - clipped.from.y);
    const steps = Math.max(1, Math.ceil(distance / context.spacing));
    const hits: HairHit[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const hit = hitHair(clipped.from.x + (clipped.to.x - clipped.from.x) * t, clipped.from.y + (clipped.to.y - clipped.from.y) * t, context.pick);
      if (hit) hits.push(hit);
    }
    return hits;
  }

  type SweepGesture = { x: number; y: number; startX: number; startY: number; hasDragged: boolean; hit?: HairHit; cuts: Map<string, number>;
    clippedIds: Set<string>; cutState?: HairState; cutPreviews: Map<string, HairHit>; sourceEditor: HairEditor; sourceRevision: number };

  function updateCutPreview(gesture: SweepGesture, strandId: string, requested = gesture.cuts.get(strandId)): void {
    gesture.cutPreviews.delete(strandId);
    const state = gesture.cutState;
    const strand = state?.strands.find((item) => item.id === strandId);
    if (!state || !strand || requested === undefined || !Number.isFinite(requested)) return;
    const s = cutLengthAt(strand.length, requested);
    if (s >= strand.length || assessActionIntent(state, { type: 'cut', strandId, atS: s }).decision !== 'Allowed') return;
    const line = hairLines.get(strandId)?.line;
    const position = line?.geometry.getAttribute('position');
    const sampleS = line?.userData.sampleS as readonly number[] | undefined;
    if (!line || !position || !Array.isArray(sampleS) || sampleS.length !== position.count || sampleS.length < 2) return;
    const next = sampleS.findIndex((value) => value >= s);
    if (next < 0) return;
    const previous = Math.max(0, next - 1), startS = sampleS[previous], endS = sampleS[next];
    const t = startS === endS ? 0 : (s - startS) / (endS - startS);
    const point = new Vector3(position.getX(previous), position.getY(previous), position.getZ(previous))
      .lerp(new Vector3(position.getX(next), position.getY(next), position.getZ(next)), t);
    gesture.cutPreviews.set(strandId, { id: strandId, s, point: line.localToWorld(point) });
  }

  function showCutPreviews(gesture: SweepGesture): void {
    // Preserve a valid frame for motion that does not change the preview.
    // Every semantic A → B → A transition invalidates older frame callbacks.
    const semantic = JSON.stringify([tool, tool === 'clip' ? clipperGuardLength() : null,
      [...gesture.cutPreviews.values()].sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, s, point }) => [id, s, point.x, point.y, point.z])]);
    if (!shownSweepPreview || shownSweepPreview.gesture !== gesture || shownSweepPreview.key !== semantic ||
        shownSweepPreview.editor !== editor || shownSweepPreview.revision !== saveQueue.revision) {
      sweepPreviewRevision += 1;
      paintedSweep = undefined;
      shownSweepPreview = { gesture, key: semantic, editor, revision: saveQueue.revision };
    }
    hideCutMarkers();
    const previews = [...gesture.cutPreviews.values()];
    for (let index = 0; index < previews.length; index += 1) {
      let marker = cutMarkers[index];
      if (!marker) {
        marker = new Mesh(cutMarkerGeometry, cutMarkerMaterial);
        marker.renderOrder = 999;
        scene.add(marker);
        cutMarkers.push(marker);
      }
      marker.position.copy(previews[index].point);
      marker.quaternion.copy(camera.quaternion);
      marker.visible = true;
    }
    if (previews.length) gameStage.setAttribute('data-cut-preview', '');
    const selected = previews.at(-1);
    selectedId = selected?.id;
    selectedS = selected?.s;
    previewCutS = selected?.s;
    cursor.visible = false;
    scissorsCursor.visible = false;
    updateOverlay();
    highlightHair(undefined, new Set(previews.map((value) => value.id)));
  }

  function clipperGuardLength(): number {
    return Number(document.querySelector<HTMLInputElement>('#clipper-length')?.value ?? 6) / 100;
  }

  function showClipPreviews(gesture: SweepGesture): void {
    gesture.cutPreviews.clear();
    const guard = clipperGuardLength();
    if (Number.isFinite(guard) && guard > 0) {
      for (const id of gesture.clippedIds) updateCutPreview(gesture, id, guard);
    }
    showCutPreviews(gesture);
  }

  function collectSweep(gesture: SweepGesture, mode: 'cut' | 'clip', x: number, y: number, context?: SweepContext, batchChangedCuts?: Set<string>): HairHit[] {
    const wasDragging = gesture.hasDragged;
    const crossedThreshold = !wasDragging && hasExceededDragThreshold({ x: gesture.startX, y: gesture.startY }, { x, y });
    if (x === gesture.x && y === gesture.y) return [];
    const hits = sweepHits(gesture.x, gesture.y, x, y, context);
    if (!wasDragging && gesture.hit) hits.unshift(gesture.hit);
    if (crossedThreshold) gesture.hasDragged = true;
    const changedCuts = batchChangedCuts ?? new Set<string>();
    for (const hit of hits) {
      if (mode === 'cut') {
        const previous = gesture.cuts.get(hit.id);
        if (previous === undefined || hit.s < previous) {
          gesture.cuts.set(hit.id, hit.s);
          changedCuts.add(hit.id);
        }
      } else gesture.clippedIds.add(hit.id);
    }
    if (!batchChangedCuts && gesture.hasDragged) {
      for (const id of wasDragging ? changedCuts : gesture.cuts.keys()) updateCutPreview(gesture, id);
    }
    gesture.x = x;
    gesture.y = y;
    return hits;
  }

  function highlightHair(strandId?: string, strandIds?: ReadonlySet<string>): void {
    for (const [id, record] of hairLines) {
      (record.ribbon.material as MeshBasicMaterial).color.set(
        id === strandId || strandIds?.has(id) ? '#ffffff' : selectedStrandIds.has(id) ? '#ffeaf1' : colorForStrand(id),
      );
    }
    requestRender();
  }

  function showCursor(hit: HairHit | undefined): void {
    selectedId = hit?.id;
    selectedS = hit?.s;
    previewCutS = tool === 'cut' ? hit?.s : undefined;
    updateOverlay();
    if (!hit) { cursor.visible = false; scissorsCursor.visible = false; highlightHair(); return; }
    cursor.position.copy(hit.point);
    cursor.quaternion.copy(camera.quaternion);
    cursor.visible = tool !== 'cut';
    scissorsCursor.position.copy(hit.point);
    scissorsCursor.quaternion.copy(camera.quaternion);
    scissorsCursor.visible = tool === 'cut';
    highlightHair(hit.id);
    requestRender();
  }

  let rotationX = 0;
  let rotationY = 0;
  function applyViewRotation(): void {
    hair.rotation.set(rotationX, rotationY, 0);
    headRig.rotation.set(rotationX, rotationY, 0);
    requestRender();
  }
  let pointer: (SweepGesture & { pointerId: number; tool: Tool; combStart?: { x: number; y: number } }) | undefined;
  type CuttingTool = 'cut' | 'clip';
  type PendingSweep = { gesture: SweepGesture; mode: CuttingTool; guard: number; key: string; editor: HairEditor; revision: number };
  let paintedSweep: { gesture: SweepGesture; key: string; editor: HairEditor; revision: number } | undefined;
  const confirmSweep = document.querySelector<HTMLButtonElement>('#confirm-sweep');
  const cancelSweep = document.querySelector<HTMLButtonElement>('#cancel-sweep');
  const undoButton = document.querySelector<HTMLButtonElement>('#undo');
  const redoButton = document.querySelector<HTMLButtonElement>('#redo');

  // Compute exactly the effective changes that cutManyAt/clipManyAt can make.
  // A target with no drawable marker must never be silently committed.
  function effectiveSweep(gesture: SweepGesture, mode: CuttingTool, guard: number): { strandId: string; s: number }[] {
    if (mode === 'clip' && (!Number.isFinite(guard) || guard <= 0)) return [];
    const state = gesture.cutState ?? editor.exportState();
    const candidates = mode === 'cut' ? gesture.cuts : new Map([...gesture.clippedIds].map((id) => [id, guard]));
    const targets: { strandId: string; s: number }[] = [];
    for (const strand of state.strands) {
      const requested = candidates.get(strand.id);
      if (requested === undefined || !Number.isFinite(requested)) continue;
      const s = cutLengthAt(strand.length, requested);
      if (s < strand.length && assessActionIntent(state, { type: 'cut', strandId: strand.id, atS: s }).decision === 'Allowed') {
        targets.push({ strandId: strand.id, s });
      }
    }
    return targets.sort((a, b) => a.strandId.localeCompare(b.strandId));
  }
  function sweepKey(mode: CuttingTool, guard: number, targets: readonly { strandId: string; s: number }[]): string {
    return JSON.stringify([mode, mode === 'clip' ? guard : null, targets.map(({ strandId, s }) => [strandId, s])]);
  }
  function previewMatches(gesture: SweepGesture, targets: readonly { strandId: string; s: number }[]): boolean {
    if (gesture.cutPreviews.size !== targets.length || !targets.every(({ strandId, s }) => gesture.cutPreviews.get(strandId)?.s === s)) return false;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    camera.updateMatrixWorld();
    const offline = document.querySelector<HTMLElement>('#offline-status');
    const warningVisible = offline && !offline.hidden && !['ready', 'preparing'].includes(offline.dataset.state ?? '') &&
      getComputedStyle(offline).visibility !== 'hidden';
    const warning = warningVisible ? offline.getBoundingClientRect() : undefined;
    for (const { strandId } of targets) {
      const point = gesture.cutPreviews.get(strandId)!.point;
      const projected = point.clone().project(camera);
      const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
      if (!Number.isFinite(depth) || depth <= 0 || !Number.isFinite(projected.x) || !Number.isFinite(projected.y) || projected.z < -1 || projected.z > 1) return false;
      const x = rect.left + (projected.x + 1) * rect.width / 2;
      const y = rect.top + (1 - projected.y) * rect.height / 2;
      const radius = 0.016 * rect.height / (2 * Math.tan(MathUtils.degToRad(camera.fov) / 2) * depth);
      if (!Number.isFinite(radius) || x - radius < Math.max(0, rect.left) || x + radius > Math.min(innerWidth, rect.right) ||
          y - radius < Math.max(0, rect.top) || y + radius > Math.min(innerHeight, rect.bottom)) return false;
      if (warning && x + radius > warning.left && x - radius < warning.right && y + radius > warning.top && y - radius < warning.bottom) return false;
    }
    return true;
  }
  function setSweepControls(show: boolean): void {
    if (confirmSweep) confirmSweep.hidden = !show;
    if (cancelSweep) cancelSweep.hidden = !show;
    if (undoButton) undoButton.hidden = show;
    if (redoButton) redoButton.hidden = show;
    syncControls();
  }
  function clearPendingSweep(): void {
    pendingSweep = undefined;
    pendingSweepReady = false;
    paintedSweep = undefined;
    setSweepControls(false);
  }
  function recordSuccessfulSweepRender(): void {
    if (document.hidden) return;
    const gesture = pendingSweep?.gesture ?? pointer;
    const mode = pendingSweep?.mode ?? pointer?.tool;
    if (!gesture || (mode !== 'cut' && mode !== 'clip') || !gesture.hasDragged) return;
    if (gesture.sourceEditor !== editor || gesture.sourceRevision !== saveQueue.revision) return;
    const guard = pendingSweep?.guard ?? clipperGuardLength();
    const targets = effectiveSweep(gesture, mode, guard);
    const key = sweepKey(mode, guard, targets);
    if (!targets.length || !previewMatches(gesture, targets)) return;
    const renderedEditor = editor, revision = saveQueue.revision, generation = graphicsGeneration, pending = pendingSweep, previewRevision = sweepPreviewRevision;
    // A completed draw is not a presentation guarantee. Wait until a further
    // visible animation frame gives the browser a chance to present it.
    requestAnimationFrame(() => {
      if (document.hidden || !graphicsAvailable() || graphicsGeneration !== generation || editor !== renderedEditor || saveQueue.revision !== revision || sweepPreviewRevision !== previewRevision) return;
      if (pending ? pendingSweep !== pending : pointer !== gesture || Boolean(pendingSweep)) return;
      const currentGuard = mode === 'clip' ? clipperGuardLength() : guard;
      const currentTargets = effectiveSweep(gesture, mode, currentGuard);
      if (sweepKey(mode, currentGuard, currentTargets) !== key || !previewMatches(gesture, currentTargets)) return;
      if (pending) {
        if (pending.key !== key || pending.editor !== editor || pending.revision !== revision) return;
        pendingSweepReady = true;
        syncControls();
      } else paintedSweep = { gesture, key, editor: renderedEditor, revision };
    });
  }

  function commitSweep(gesture: SweepGesture, mode: CuttingTool, guard: number): void {
    if (mode === 'cut') {
      const targets = [...gesture.cuts].map(([strandId, arcLengthMeters]) => ({ strandId, arcLengthMeters }));
      const blocked = targets.map((target) => assessActionIntent(editor.exportState(), { type: 'cut', strandId: target.strandId, atS: target.arcLengthMeters }))
        .find((assessment) => assessment.decision !== 'Allowed');
      const results = applyEdit((candidate) => candidate.cutManyAt(targets), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0
        ? `一次剪短 ${results.map((result) => result.strandId).join('、')} 共 ${results.length} 束${blocked ? '；部分髮束未剪：' + blocked.message : ''}`
        : blocked?.message ?? '剪刀未切到可移除的髮尾';
      return;
    }
    const targetIds = [...gesture.clippedIds];
    const blocked = targetIds.map((strandId) => assessActionIntent(editor.exportState(), { type: 'cut', strandId, atS: guard }))
      .find((assessment) => assessment.decision !== 'Allowed');
    const results = applyEdit((candidate) => candidate.clipManyAt(targetIds, guard), (edits) => edits.length > 0);
    if (results === undefined) return;
    if (results.length > 0) persistState();
    redraw();
    appStatus.textContent = results.length > 0
      ? `電剪修短 ${results.map((result) => result.strandId).join('、')} 至 ${Math.round(guard * 100)} cm${blocked ? '；部分髮束未剪：' + blocked.message : ''}`
      : blocked?.message ?? '命中髮束已短於設定留髮長度';
  }

  function finishSweep(gesture: SweepGesture, mode: CuttingTool): void {
    if (gesture.sourceEditor !== editor || gesture.sourceRevision !== saveQueue.revision || manualLoadInProgress) {
      appStatus.textContent = '髮型正在變更，已取消剪髮';
      return;
    }
    const guard = clipperGuardLength();
    const targets = effectiveSweep(gesture, mode, guard);
    if (!targets.length) { commitSweep(gesture, mode, guard); return; }
    const key = sweepKey(mode, guard, targets);
    // Only a successful render of the exact current targets can fast-commit.
    const alreadyPainted = paintedSweep?.gesture === gesture && paintedSweep.key === key && paintedSweep.editor === editor && paintedSweep.revision === saveQueue.revision;
    gesture.cutPreviews.clear();
    for (const { strandId, s } of targets) updateCutPreview(gesture, strandId, s);
    if (!previewMatches(gesture, targets)) {
      appStatus.textContent = '切口不在可見畫面，請縮小畫面或調整角度後再試';
      requestRender();
      return;
    }
    if (alreadyPainted && !document.hidden) { commitSweep(gesture, mode, guard); return; }
    pendingSweep = { gesture, mode, guard, key, editor, revision: saveQueue.revision };
    pendingSweepReady = false;
    setSweepControls(true);
    showCutPreviews(gesture);
    appStatus.textContent = '請檢查切口，然後確認或取消剪髮';
  }
  const activePointers = new Map<number, { x: number; y: number }>();
  let lastPinchDistance: number | undefined;
  let lastPinchCenter: PanPosition | undefined;
  function cancelActiveGesture(): void {
    if (pendingSweep) clearPendingSweep();
    paintedSweep = undefined;
    shownSweepPreview = undefined;
    sweepPreviewRevision += 1;
    pointer = undefined;
    activePointers.clear();
    lastPinchDistance = undefined;
    lastPinchCenter = undefined;
    cursor.visible = false;
    scissorsCursor.visible = false;
    hideCutMarkers();
    if (tool === 'clip') selectedId = undefined;
    selectedS = undefined;
    previewCutS = undefined;
    updateOverlay();
    highlightHair();
    requestRender();
  }
  // Track physical contacts across the page separately from the canvas gesture.
  // Cancelling a gesture must not make fingers that are still down disappear.
  const pagePointers = new Set<number>();
  let touchCount = 0;
  let editingLocked = false;
  function releaseEditingLockIfClear(): void {
    if (pagePointers.size === 0 && touchCount === 0) editingLocked = false;
  }
  document.addEventListener('pointerdown', (event) => {
    pagePointers.add(event.pointerId);
    if (tool !== 'rotate' && (editingLocked || pagePointers.size > 1 ||
      (event.pointerType === 'touch' && !event.isPrimary) || (event.pointerType !== 'touch' && touchCount > 0))) {
      editingLocked = true;
      cancelActiveGesture();
    }
  }, true);
  const releasePagePointer = (event: PointerEvent): void => {
    pagePointers.delete(event.pointerId);
    releaseEditingLockIfClear();
  };
  document.addEventListener('pointerup', releasePagePointer, true);
  document.addEventListener('pointercancel', releasePagePointer, true);
  // A browser can cancel Pointer Events while a physical touch is still down.
  document.addEventListener('touchstart', (event) => {
    touchCount = event.touches.length;
    if (tool !== 'rotate' && touchCount > 1) { editingLocked = true; cancelActiveGesture(); }
  }, { capture: true, passive: true });
  const releaseTouch = (event: TouchEvent): void => {
    touchCount = event.touches.length;
    releaseEditingLockIfClear();
  };
  document.addEventListener('touchend', releaseTouch, { capture: true, passive: true });
  document.addEventListener('touchcancel', releaseTouch, { capture: true, passive: true });
  function cancelForPageInterruption(): void {
    cancelActiveGesture();
    pagePointers.clear();
    touchCount = 0;
    editingLocked = false;
  }
  window.addEventListener('blur', cancelForPageInterruption);
  window.addEventListener('pagehide', cancelForPageInterruption);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelForPageInterruption(); });
  function pinchCenter(): PanPosition | undefined {
    const points = [...activePointers.values()];
    return points.length === 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : undefined;
  }
  function pinchDistance(): number | undefined {
    const points = [...activePointers.values()];
    return points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : undefined;
  }
  function commitTap(tool: Tool, hit: HairHit): void {
    if (tool === 'select' && hit) {
      if (selectedStrandIds.has(hit.id)) selectedStrandIds.delete(hit.id);
      else selectedStrandIds.add(hit.id);
      selectedId = hit.id;
      redraw();
      appStatus.textContent = `已選取 ${[...selectedStrandIds].join('、') || '無髮束'}`;
    } else if (tool === 'grow' && hit) {
      const result = applyEdit((candidate) => candidate.growBy(hit.id, 0.05), (edit) => edit.changed);
      if (result === undefined) return;
      if (result.changed) persistState();
      redraw();
      appStatus.textContent = growthMessage(result);
    } else if (tool === 'tuck' && hit) {
      const strand = editor.exportState().strands.find((item) => item.id === hit.id);
      const side = strand && strand.root[0] < 0 ? 'left' : 'right';
      const result = applyEdit((candidate) => candidate.tuckBehindEar(hit.id, side), (edit) => edit.changed);
      if (result === undefined) return;
      if (result.changed) persistState();
      redraw();
      appStatus.textContent = result.changed ? `已將 ${hit.id} 夾到${side === 'left' ? '左' : '右'}耳後` : '此髮束已在指定耳後';
    } else if (tool === 'ponytail' && hit) {
      const height = document.querySelector<HTMLSelectElement>('#ponytail-height')?.value === 'high' ? 'high' : 'low';
      const tie = height === 'high'
        ? { id: 'pony-high', anchor: [0, 0.17, -0.16] as Vector3Tuple, gatherS: 0.14 }
        : { id: 'pony-low', anchor: [0, 0.02, -0.18] as Vector3Tuple, gatherS: 0.16 };
      const targetIds = selectedStrandIds.size > 0 ? [...selectedStrandIds] : editor.exportState().strands.map((strand) => strand.id);
      const assessment = assessActionIntent(editor.exportState(), { type: 'tie', strandIds: targetIds, tie });
      if (assessment.decision !== 'Allowed') {
        appStatus.textContent = assessment.message;
        requestRender();
        return;
      }
      const results = applyEdit((candidate) => candidate.tieStrands(targetIds, {
        ...tie,
      }), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0 ? `已將 ${results.length} 束髮綁成${height === 'high' ? '高' : '低'}馬尾` : '髮束已綁定或長度不足';
    } else if (tool === 'halfup' && hit) {
      const targetIds = selectedStrandIds.size > 0 ? [...selectedStrandIds] : ['B', 'C'];
      const tie = { id: 'half-up', anchor: [0, 0.12, -0.15] as Vector3Tuple, gatherS: 0.13 };
      const assessment = assessActionIntent(editor.exportState(), { type: 'tie', strandIds: targetIds, tie });
      if (assessment.decision !== 'Allowed') {
        appStatus.textContent = assessment.message;
        requestRender();
        return;
      }
      const results = applyEdit((candidate) => candidate.tieStrands(targetIds, tie), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0 ? '已將上半部髮束綁成公主頭' : '上半部髮束已綁定或長度不足';
    } else if (tool === 'pair' && hit) {
      const selected = [...selectedStrandIds]
        .map((id) => editor.exportState().strands.find((strand) => strand.id === id))
        .filter((strand): strand is NonNullable<typeof strand> => Boolean(strand))
        .sort((left, right) => left.root[0] - right.root[0]);
      if (selected.length < 2) {
        appStatus.textContent = '請先用「選取」揀至少兩束髮，再建立兩束綁';
        requestRender();
        return;
      }
      const splitAt = Math.ceil(selected.length / 2);
      const leftIds = selected.slice(0, splitAt).map((strand) => strand.id);
      const rightIds = selected.slice(splitAt).map((strand) => strand.id);
      const anchor: Vector3Tuple = [0, 0.04, -0.18];
      const groups = [
        { strandIds: leftIds, tie: { id: 'pair-left', anchor, gatherS: 0.15 } },
        { strandIds: rightIds, tie: { id: 'pair-right', anchor, gatherS: 0.15 } },
      ];
      const assessment = groups.map((group) => assessActionIntent(editor.exportState(), { type: 'tie' as const, ...group }))
        .find((result) => result.decision !== 'Allowed');
      if (assessment) {
        appStatus.textContent = assessment.message;
        requestRender();
        return;
      }
      const results = applyEdit((candidate) => candidate.tieGroups(groups), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0
        ? `已把 ${leftIds.join('、')} 與 ${rightIds.join('、')} 綁到同一位置`
        : '髮束已綁定或長度不足';
    } else if (tool === 'braid' && hit) {
      const selected = selectedStrandIds.size === 3 ? [...selectedStrandIds] as [string, string, string] : ['B', 'C', 'D'] as [string, string, string];
      const selectedStrands = selected.map((id) => editor.exportState().strands.find((strand) => strand.id === id));
      const sharedTie = selectedStrands[0]?.tie && selectedStrands.every((strand) => strand?.tie?.id === selectedStrands[0]?.tie?.id)
        ? selectedStrands[0].tie
        : undefined;
      const startS = Math.max(0.04, (sharedTie?.gatherS ?? 0.02) + 0.02);
      const endS = Math.min(0.24, ...selectedStrands.map((strand) => strand?.length ?? 0));
      const braid = {
        id: 'braid-demo', axisOrigin: sharedTie?.anchor ?? [0.04, 0.22, -0.02], startS, endS, radius: 0.018, pitch: 0.055,
      } as const;
      const assessment = assessActionIntent(editor.exportState(), { type: 'braid', strandIds: selected, braid });
      if (assessment.decision !== 'Allowed') {
        appStatus.textContent = assessment.message;
        requestRender();
        return;
      }
      const results = applyEdit((candidate) => candidate.braidStrands(selected, braid), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0 ? `已以 ${selected.join('、')} 建立三股辮路徑` : '需要三束未編髮或髮束長度不足';
    } else if (tool === 'sweep' && hit) {
      const side = document.querySelector<HTMLSelectElement>('#sweep-side')?.value === 'right' ? 'right' : 'left';
      const results = applyEdit((candidate) => candidate.sweepToSide(side), (edits) => edits.length > 0);
      if (results === undefined) return;
      if (results.length > 0) persistState();
      redraw();
      appStatus.textContent = results.length > 0 ? `已將 ${results.length} 束髮撥向${side === 'left' ? '左' : '右'}側` : '髮束已在指定側';
    }
  }
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (!storageInitialized || !graphicsAvailable()) return;
    if (pendingSweep) { cancelActiveGesture(); return; }
    if (tool !== 'rotate' && editingLocked) return;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (activePointers.size > 1 && tool !== 'rotate') {
      pointer = undefined;
      cursor.visible = false;
      scissorsCursor.visible = false;
      hideCutMarkers();
      if (tool === 'clip') selectedId = undefined;
      selectedS = undefined;
      previewCutS = undefined;
      updateOverlay();
      requestRender();
      return;
    }
    if (tool === 'rotate' && activePointers.size > 1) {
      renderer.domElement.setPointerCapture(event.pointerId);
      lastPinchDistance = pinchDistance();
      lastPinchCenter = pinchCenter();
      return;
    }
    const hit = hitHair(event.clientX, event.clientY);
    const cuts = new Map<string, number>();
    const clippedIds = new Set<string>();
    pointer = { pointerId: event.pointerId, tool, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, hasDragged: false, hit, cuts, clippedIds, cutState: tool === 'cut' || tool === 'clip' ? editor.exportState() : undefined, cutPreviews: new Map(), sourceEditor: editor, sourceRevision: saveQueue.revision, combStart: { x: event.clientX, y: event.clientY } };
    renderer.domElement.setPointerCapture(event.pointerId);
    lastPinchDistance = pinchDistance();
    lastPinchCenter = pinchCenter();
    if (tool !== 'rotate') showCursor(hit);
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (!graphicsAvailable()) { if (pointer) cancelActiveGesture(); return; }
    if (!activePointers.has(event.pointerId)) return;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!pointer || (tool !== 'rotate' && event.pointerId !== pointer.pointerId)) return;
    if (['select', 'grow', 'tuck', 'ponytail', 'halfup', 'pair', 'braid', 'sweep'].includes(tool) && !pointer.hasDragged) {
      // A delivered endpoint can return to the start after an intermediate
      // coalesced point exceeded the tap threshold. Never turn that drag into
      // a tap merely because its last position moved back.
      const start = { x: pointer.startX, y: pointer.startY };
      if (coalescedSweepPoints(event).some((point) => hasExceededDragThreshold(start, point))) pointer.hasDragged = true;
    }
    if (tool === 'cut') {
      const points = coalescedSweepPoints(event);
      if (!points.some((point) => point.x !== pointer!.x || point.y !== pointer!.y)) return;
      // Keep tentative hits while the finger is inside the tap threshold.
      // They become actionable only if the gesture later crosses it; this
      // retains early turns without storing an unbounded history of points.
      const wasDragging = pointer.hasDragged;
      const context = prepareSweepContext(), changedCuts = new Set<string>();
      for (const point of points) collectSweep(pointer, 'cut', point.x, point.y, context, changedCuts);
      if (pointer.hasDragged) {
        for (const id of wasDragging ? changedCuts : pointer.cuts.keys()) updateCutPreview(pointer, id);
        showCutPreviews(pointer);
      }
      return;
    }
    if (tool === 'clip') {
      // Like scissors, a coalesced move may turn across hair before ending
      // elsewhere. Retain tentative hits until the drag threshold is met.
      const points = coalescedSweepPoints(event);
      if (!points.some((point) => point.x !== pointer!.x || point.y !== pointer!.y)) return;
      const context = prepareSweepContext();
      for (const point of points) collectSweep(pointer, 'clip', point.x, point.y, context);
      if (pointer.hasDragged) showClipPreviews(pointer);
      return;
    }
    if (tool === 'comb') { showCursor(hitHair(event.clientX, event.clientY)); return; }
    if (tool === 'part') {
      if (hasExceededDragThreshold(pointer, { x: event.clientX, y: event.clientY })) pointer.hasDragged = true;
      return;
    }
    if (tool === 'curl') {
      if (hasExceededDragThreshold(pointer, { x: event.clientX, y: event.clientY })) pointer.hasDragged = true;
      // Curl is committed to the strand hit on pointerdown; keep its preview
      // fixed while the finger moves across other strands or empty space.
      showCursor(pointer.hit);
      return;
    }
    if (tool === 'grow') {
      // A grow tap applies to the original hit; long drags apply nothing.
      showCursor(pointer.hasDragged ? undefined : pointer.hit);
      return;
    }
    if (tool !== 'rotate') return;
    const nextPinchDistance = pinchDistance();
    const nextPinchCenter = pinchCenter();
    if (activePointers.size > 1 && (nextPinchDistance === undefined || lastPinchDistance === undefined)) return;
    if (nextPinchDistance !== undefined && lastPinchDistance !== undefined) {
      if (nextPinchCenter && lastPinchCenter) {
        const pan = panCamera(camera.position, { x: nextPinchCenter.x - lastPinchCenter.x, y: nextPinchCenter.y - lastPinchCenter.y }, camera.position.z, MathUtils.degToRad(camera.fov), renderer.domElement.clientHeight);
        camera.position.x = pan.x;
        camera.position.y = pan.y;
      }
      camera.position.z = MathUtils.clamp(camera.position.z - (nextPinchDistance - lastPinchDistance) * 0.0025, 0.72, 2.2);
      lastPinchDistance = nextPinchDistance;
      lastPinchCenter = nextPinchCenter;
      requestRender();
      return;
    }
    rotationY += (event.clientX - pointer.x) * 0.01;
    rotationX = MathUtils.clamp(rotationX + (event.clientY - pointer.y) * 0.008, -0.45, 0.45);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    applyViewRotation();
  });
  function finishGesture(event: PointerEvent, cancelled = false): void {
    if (!graphicsAvailable()) { cancelActiveGesture(); return; }
    if (!activePointers.has(event.pointerId)) return;
    if (cancelled && tool === 'rotate') { cancelActiveGesture(); return; }
    // A fast single-finger rotation may deliver its last position only on
    // pointerup. Rebased multi-touch survivors use the same coordinate here.
    if (tool === 'rotate' && pointer?.tool === 'rotate' && activePointers.size === 1 && pointer.pointerId === event.pointerId) {
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (dx !== 0 || dy !== 0) {
        rotationY += dx * 0.01;
        rotationX = MathUtils.clamp(rotationX + dy * 0.008, -0.45, 0.45);
        applyViewRotation();
      }
    }
    activePointers.delete(event.pointerId);
    lastPinchDistance = pinchDistance();
    lastPinchCenter = pinchCenter();
    if (pointer && tool === 'rotate' && pointer.tool === 'rotate' && activePointers.size > 0) {
      // Rebase the surviving finger at its latest position, regardless of which
      // finger ended first, to continue rotating without a jump.
      if (activePointers.size === 1) {
        const [remainingId, position] = activePointers.entries().next().value!;
        pointer.pointerId = remainingId;
        pointer.x = position.x;
        pointer.y = position.y;
      }
      return;
    }
    if (!pointer || event.pointerId !== pointer.pointerId) return;
    const gesture = pointer;
    pointer = undefined;
    cursor.visible = false;
    scissorsCursor.visible = false;
    hideCutMarkers();
    if (tool === 'clip') selectedId = undefined;
    selectedS = undefined;
    previewCutS = undefined;
    updateOverlay();
    highlightHair();
    if (cancelled || gesture.tool !== tool) { requestRender(); return; }
    // The final position can arrive only with pointerup (e.g. a fast flick).
    if (tool === 'cut' || tool === 'clip') collectSweep(gesture, tool, event.clientX, event.clientY);
    if (tool === 'curl' && hasExceededDragThreshold(gesture, { x: event.clientX, y: event.clientY })) gesture.hasDragged = true;
    const rect = renderer.domElement.getBoundingClientRect();
    const releasedInside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (gesture.hit && releasedInside && !gesture.hasDragged && !hasExceededDragThreshold(gesture, { x: event.clientX, y: event.clientY }) && ['select', 'grow', 'tuck', 'ponytail', 'halfup', 'pair', 'braid', 'sweep'].includes(tool)) {
      commitTap(tool, gesture.hit);
      return;
    }
    if (tool === 'cut' && gesture.hasDragged && gesture.cuts.size > 0) { finishSweep(gesture, 'cut'); return; }
    if (tool === 'clip' && gesture.hasDragged && gesture.clippedIds.size > 0) { finishSweep(gesture, 'clip'); return; }
    if (tool === 'curl' && gesture.hit && gesture.hasDragged) {
      const strand = editor.exportState().strands.find((item) => item.id === gesture.hit?.id);
      if (!strand) return;
      const direction = curlDirectionFromDrag(gesture.startX, event.clientX);
      if (direction === undefined) return;
      const spanSetting = document.querySelector<HTMLSelectElement>('#curl-span')?.value ?? 'auto';
      const span = spanSetting === 'auto' ? undefined : Number(spanSetting);
      const interval = freeCurlInterval(gesture.hit.s, strand.length, strand.curls, span);
      if (!interval) {
        appStatus.textContent = '未能選取可捲曲的範圍';
        return;
      }
      const result = applyEdit((candidate) => candidate.curlRange(strand.id, { ...interval, radius: 0.025, pitch: 0.08, phase: 0.3, direction }), (edit) => edit.changed);
      if (result === undefined) return;
      if (result.changed) persistState();
      redraw();
      appStatus.textContent = result.changed ? `已捲曲 ${strand.id} 的 ${Math.round(interval.startS * 100)} 至 ${Math.round(interval.endS * 100)} cm` : result.reason ?? '未能建立捲曲';
    }
    if (tool === 'comb' && gesture.hit && gesture.combStart) {
      const combStart = gesture.combStart;
      const result = applyEdit((candidate) => candidate.combBy(gesture.hit!.id, [
        (event.clientX - combStart.x) * 0.0025,
        0,
        -(event.clientY - combStart.y) * 0.0025,
      ]), (edit) => edit.changed);
      if (result === undefined) return;
      if (result.changed) persistState();
      redraw();
      appStatus.textContent = result.changed ? `已向指定方向撥動 ${gesture.hit.id}` : result.reason ?? '梳子未產生有效位移';
    }
    if (tool === 'part' && gesture.combStart && gesture.hasDragged) {
      const rect = renderer.domElement.getBoundingClientRect();
      const partingX = MathUtils.clamp(((event.clientX - rect.left) / rect.width - 0.5) * 0.3, -0.15, 0.15);
      const result = applyEdit((candidate) => candidate.setParting(partingX), (edit) => edit.changed);
      if (result === undefined) return;
      if (result.changed) persistState();
      redraw();
      appStatus.textContent = result.changed ? `已移動分界至 ${Math.round(partingX * 100)} cm` : '分界位置未改變';
    }
  }
  renderer.domElement.addEventListener('pointerup', (event) => finishGesture(event));
  renderer.domElement.addEventListener('pointercancel', (event) => finishGesture(event, true));
  renderer.domElement.addEventListener('lostpointercapture', (event) => finishGesture(event, true));
  renderer.domElement.addEventListener('pointerleave', () => { if (!pointer && !pendingSweep) showCursor(undefined); });
  renderer.domElement.addEventListener('pointermove', (event) => { if (graphicsAvailable() && !pointer && !pendingSweep && tool !== 'rotate') showCursor(hitHair(event.clientX, event.clientY)); });
  cancelSweep?.addEventListener('click', () => {
    cancelActiveGesture();
    appStatus.textContent = '已取消剪髮；原髮型保留';
  });
  confirmSweep?.addEventListener('click', () => {
    const pending = pendingSweep;
    if (!pending || !pendingSweepReady || document.hidden || !graphicsAvailable() || editingLocked || tool !== pending.mode) return;
    const targets = effectiveSweep(pending.gesture, pending.mode, pending.guard);
    const valid = editor === pending.editor && saveQueue.revision === pending.revision &&
      (pending.mode !== 'clip' || clipperGuardLength() === pending.guard) &&
      sweepKey(pending.mode, pending.guard, targets) === pending.key && previewMatches(pending.gesture, targets);
    if (!valid) {
      cancelActiveGesture();
      appStatus.textContent = '髮型或設定已改變，已取消剪髮';
      return;
    }
    clearPendingSweep();
    hideCutMarkers();
    selectedId = undefined;
    selectedS = undefined;
    previewCutS = undefined;
    updateOverlay();
    commitSweep(pending.gesture, pending.mode, pending.guard);
  });

  const backupDialog = document.querySelector<HTMLDialogElement>('#backup-dialog');
  const prepareBackup = document.querySelector<HTMLButtonElement>('#prepare-conflict-backup');
  const downloadBackup = document.querySelector<HTMLAnchorElement>('#download-conflict-backup');
  const backupStatus = document.querySelector<HTMLElement>('#conflict-backup-status');
  const backupError = document.querySelector<HTMLElement>('#conflict-backup-error');
  let backupUrl: string | undefined;
  let backupGeneration = 0;
  function clearPreparedBackup(): void {
    backupGeneration += 1;
    backupPreparing = false;
    if (prepareBackup) prepareBackup.disabled = false;
    if (backupUrl) URL.revokeObjectURL(backupUrl);
    backupUrl = undefined;
    if (downloadBackup) { downloadBackup.hidden = true; downloadBackup.removeAttribute('href'); }
    if (backupStatus) backupStatus.textContent = '';
    if (backupError) { backupError.hidden = true; backupError.textContent = ''; }
  }
  function openBackupDialog(): void {
    if (!storageInitialized || !backupDialog || backupDialog.open) return;
    cancelActiveGesture();
    clearPreparedBackup();
    if (typeof backupDialog.showModal === 'function') backupDialog.showModal();
    else backupDialog.setAttribute('open', '');
  }
  backupButton?.addEventListener('click', openBackupDialog);
  document.querySelector<HTMLButtonElement>('#close-conflict-backup')?.addEventListener('click', () => {
    // close events can be delayed; cancel this preparation immediately.
    clearPreparedBackup();
    if (typeof backupDialog?.close === 'function') backupDialog.close();
    else backupDialog?.removeAttribute('open');
  });
  // A queued close event from a previous opening must not clear a newly
  // reopened dialog or its in-flight preparation.
  backupDialog?.addEventListener('close', () => { if (!backupDialog.open) clearPreparedBackup(); });
  prepareBackup?.addEventListener('click', () => {
    if (!backupDialog?.open || backupPreparing) return;
    clearPreparedBackup();
    const generation = backupGeneration;
    backupPreparing = true;
    prepareBackup.disabled = true;
    if (backupStatus) backupStatus.textContent = '正在準備本機備份…';
    void (async () => {
      try {
        await saveQueue.settled();
        const revision = saveQueue.revision;
        const meaningful = memoryHasMeaningfulState;
        const current = JSON.stringify(editor.exportHistory());
        const backup = await readConflictBackup(meaningful ? current : undefined);
        const recoveryArchives = await listRecoveryArchives();
        if (generation !== backupGeneration || !backupDialog.open) return;
        if (revision !== saveQueue.revision || meaningful !== memoryHasMeaningfulState || current !== JSON.stringify(editor.exportHistory())) {
          throw new Error('準備期間本頁髮型發生變更，請重試');
        }
        const file = new Blob([JSON.stringify({ ...backup, recoveryArchives }, null, 2)], { type: 'application/json' });
        backupUrl = URL.createObjectURL(file);
        if (downloadBackup) { downloadBackup.href = backupUrl; downloadBackup.hidden = false; }
        if (backupStatus) backupStatus.textContent = '備份已準備好，請按「下載備份」。';
      } catch (error) {
        if (generation !== backupGeneration || !backupDialog.open) return;
        if (backupStatus) backupStatus.textContent = '';
        if (backupError) {
          backupError.textContent = error instanceof Error ? error.message : '無法準備本機備份，資料未作修改。';
          backupError.hidden = false;
        }
      } finally {
        if (generation === backupGeneration) {
          backupPreparing = false;
          prepareBackup.disabled = false;
        }
      }
    })();
  });

  const recoveryDialog = document.querySelector<HTMLDialogElement>('#recovery-dialog');
  const recoveryStatus = document.querySelector<HTMLElement>('#recovery-status');
  const recoveryError = document.querySelector<HTMLElement>('#recovery-error');
  const recoveryFieldset = document.querySelector<HTMLFieldSetElement>('#recovery-candidates');
  let recoverySnapshot: ConflictBackup | undefined;
  let recoveryCandidates: RecoveryCandidate[] = [];
  let recoveryRevision = 0;
  let recoveryEditorSnapshot = '';
  let recoveryMeaningful = false;
  function recoveryFailure(message: string): void {
    if (recoveryStatus) recoveryStatus.textContent = '';
    if (recoveryError) { recoveryError.textContent = message; recoveryError.hidden = false; }
  }
  function closeRecovery(): void {
    if (recoveryBusy) return;
    recoverySession += 1;
    recoveryActive = false;
    recoverySnapshot = undefined;
    recoveryCandidates = [];
    if (recoveryDialog?.open) {
      if (typeof recoveryDialog.close === 'function') recoveryDialog.close();
      else recoveryDialog.removeAttribute('open');
    }
    syncControls();
    requestRender();
  }
  document.querySelector<HTMLButtonElement>('#cancel-recovery')?.addEventListener('click', closeRecovery);
  recoveryDialog?.addEventListener('cancel', (event) => { event.preventDefault(); closeRecovery(); });
  recoveryDialog?.addEventListener('close', () => { if (!recoveryDialog.open && recoveryActive && !recoveryBusy) closeRecovery(); });
  document.querySelector<HTMLButtonElement>('#open-recovery')?.addEventListener('click', () => {
    if (!backupDialog?.open || !recoveryDialog || !recoveryFieldset || recoveryActive || manualLoadInProgress) return;
    clearPreparedBackup();
    if (typeof backupDialog.close === 'function') backupDialog.close();
    else backupDialog.removeAttribute('open');
    cancelActiveGesture();
    recoveryActive = true;
    const session = ++recoverySession;
    recoverySnapshot = undefined;
    recoveryCandidates = [];
    recoveryFieldset.replaceChildren();
    recoveryFieldset.disabled = true;
    if (recoveryStatus) recoveryStatus.textContent = '正在檢查可用版本…';
    if (recoveryError) { recoveryError.hidden = true; recoveryError.textContent = ''; }
    if (typeof recoveryDialog.showModal === 'function') recoveryDialog.showModal();
    else recoveryDialog.setAttribute('open', '');
    syncControls();
    void (async () => {
      try {
        await saveQueue.settled();
        const revision = saveQueue.revision;
        const current = JSON.stringify(editor.exportHistory());
        const meaningful = memoryHasMeaningfulState;
        const snapshot = await readConflictBackup(meaningful ? current : undefined);
        const archives = await listRecoveryArchives();
        if (!recoveryActive || session !== recoverySession) return;
        if (revision !== saveQueue.revision || current !== JSON.stringify(editor.exportHistory()) || meaningful !== memoryHasMeaningfulState) throw new Error('準備期間髮型已改變，請關閉後重新開啟。');
        recoveryCandidates = enumerateRecoveryCandidates(snapshot, archives);
        recoverySnapshot = snapshot;
        recoveryRevision = revision;
        recoveryEditorSnapshot = current;
        recoveryMeaningful = meaningful;
        for (const candidate of recoveryCandidates) {
          const label = document.createElement('label');
          const radio = document.createElement('input');
          radio.type = 'radio'; radio.name = 'recovery-source'; radio.value = candidate.id;
          const description = document.createElement('span');
          const strands = candidate.strands.slice(0, 4).map((strand) => `${strand.id.slice(0, 24)}：${Math.round(strand.lengthMeters * 100)} cm／${strand.curlCount} 卷`).join('、');
          description.textContent = `${candidate.label}｜${candidate.strandCount} 束｜${strands}${candidate.strands.length > 4 ? '…' : ''}｜Undo ${candidate.undoCount}／Redo ${candidate.redoCount}`;
          radio.addEventListener('change', syncControls);
          label.append(radio, description);
          recoveryFieldset.append(label);
        }
        recoveryFieldset.disabled = recoveryCandidates.length === 0;
        if (recoveryStatus) recoveryStatus.textContent = recoveryCandidates.length ? '請先選擇要還原的版本。' : '沒有可安全讀取的版本，原有資料未修改。';
        syncControls();
      } catch (error) {
        if (recoveryActive && session === recoverySession) recoveryFailure(error instanceof Error ? error.message : '無法檢查存檔，資料未作修改。');
      }
    })();
  });
  document.querySelector<HTMLButtonElement>('#confirm-recovery')?.addEventListener('click', () => {
    if (!recoveryActive || recoveryBusy || !recoverySnapshot || !recoveryFieldset || recoveryFieldset.disabled || graphicsState !== 'ready' || renderer.getContext().isContextLost()) return;
    const id = document.querySelector<HTMLInputElement>('input[name="recovery-source"]:checked')?.value;
    const candidate = recoveryCandidates.find((item) => item.id === id);
    if (!candidate) return;
    const memoryUnchanged = () => recoveryRevision === saveQueue.revision && recoveryEditorSnapshot === JSON.stringify(editor.exportHistory()) && recoveryMeaningful === memoryHasMeaningfulState;
    if (!memoryUnchanged()) { recoveryFieldset.disabled = true; recoveryFailure('髮型已改變，請關閉後重新開啟。'); syncControls(); return; }
    if (!window.confirm('還原會切換目前髮型。原有資料和本頁髮型會先保留為本機備份，繼續嗎？')) return;
    if (!memoryUnchanged()) { recoveryFieldset.disabled = true; recoveryFailure('髮型已改變，請關閉後重新開啟。'); syncControls(); return; }
    recoveryBusy = true;
    recoveryFieldset.disabled = true;
    syncControls();
    void (async () => {
      try {
        const result = await resolveConflict(recoverySnapshot!, candidate.choice);
        storageToken = { current: JSON.stringify(result.history), legacy: undefined, localGuard: result.guard };
        if (result.legacyChanged || !legacySnapshotMatches(result.guard) || !memoryUnchanged()) {
          protectLegacyConflict();
          recoveryFailure('還原期間資料有變；原有資料已保留，儲存已暫停。請關閉後重新檢查。');
          return;
        }
        editor = new HairEditor(result.history.current, result.history);
        selectedId = undefined;
        selectedStrandIds.clear();
        memoryHasMeaningfulState = true;
        hasUnsavedChanges = false;
        storageProtected = false;
        storageConflict = false;
        clearStorageWarning();
        recoveryBusy = false;
        closeRecovery();
        redraw();
        appStatus.textContent = '已還原所選版本；原有資料保留於本機備份';
      } catch (error) {
        recoveryFailure(error instanceof Error ? `無法還原：${error.message}。請關閉後重新檢查。` : '無法還原，原有資料未改動。請關閉後重新檢查。');
      } finally {
        recoveryBusy = false;
        syncControls();
      }
    })();
  });

  const toolDrawer = document.querySelector<HTMLDialogElement>('#tool-drawer');
  // Context loss can become observable immediately before its event is delivered.
  // Do not accept an editing button click in that brief window either.
  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('button, input, select') : null;
    if (pendingSweep && control && control.id !== 'confirm-sweep' && control.id !== 'cancel-sweep') cancelActiveGesture();
    if (recoveryActive) {
      if (control && !control.closest('#recovery-dialog')) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    const safeDuringLoss = control?.id === 'save' || control?.id === 'backup-conflict' || Boolean(control?.closest('#backup-dialog'));
    if (control && !safeDuringLoss && !graphicsAvailable()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  renderer.domElement.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    graphicsState = 'lost';
    graphicsGeneration += 1;
    cancelActiveGesture();
    if (toolDrawer?.open) toolDrawer.close();
    if (contextWarningText) contextWarningText.textContent = '3D 畫面暫時中斷，已暫停操作；髮型資料仍保留。';
    if (contextWarning) contextWarning.hidden = false;
    syncControls();
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    graphicsState = 'restoring';
    requestRender();
  });
  document.querySelector<HTMLButtonElement>('#more-tools')?.addEventListener('click', () => {
    if (!toolDrawer) return;
    if (typeof toolDrawer.showModal === 'function') toolDrawer.showModal();
    else toolDrawer.setAttribute('open', '');
  });
  document.querySelector<HTMLButtonElement>('#close-tools')?.addEventListener('click', () => toolDrawer?.close());
  document.querySelector<HTMLButtonElement>('#manage-recovery')?.addEventListener('click', () => { toolDrawer?.close(); openBackupDialog(); });
  toolDrawer?.addEventListener('click', (event) => {
    if (event.target === toolDrawer) toolDrawer.close();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
    button.addEventListener('click', () => {
      // A tool switch cancels any unfinished canvas gesture.
      cancelActiveGesture();
      tool = button.dataset.tool as Tool;
      if (tool !== 'rotate' && (pagePointers.size > 0 || touchCount > 0)) editingLocked = true;
      document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((item) => item.classList.toggle('active', item.dataset.tool === tool));
      toolDrawer?.close();
      redraw();
    });
  });
  const clipperLength = document.querySelector<HTMLInputElement>('#clipper-length');
  const clipperLengthValue = document.querySelector<HTMLOutputElement>('#clipper-length-value');
  clipperLength?.addEventListener('input', () => {
    if (clipperLengthValue) clipperLengthValue.value = `${clipperLength.value} cm`;
    if (pendingSweep) cancelActiveGesture();
    if (tool === 'clip' && pointer?.tool === 'clip' && pointer.hasDragged) showClipPreviews(pointer);
  });
  document.querySelector<HTMLButtonElement>('#undo')?.addEventListener('click', () => {
    if (!editor.canUndo) return;
    cancelActiveGesture();
    editor.undo();
    persistState();
    redraw();
  });
  document.querySelector<HTMLButtonElement>('#redo')?.addEventListener('click', () => { if (!editor.canRedo) return; cancelActiveGesture(); editor.redo(); persistState(); redraw(); });
  document.querySelector<HTMLButtonElement>('#clear-selection')?.addEventListener('click', () => {
    cancelActiveGesture();
    selectedStrandIds.clear();
    selectedId = undefined;
    redraw();
    appStatus.textContent = '已取消所有髮束選取';
  });
  document.querySelector<HTMLButtonElement>('#save')?.addEventListener('click', () => {
    void persistState(false).then((saved) => { appStatus.textContent = saved ? '已儲存到本機瀏覽器' : '瀏覽器拒絕本機儲存'; });
  });
  document.querySelector<HTMLButtonElement>('#load')?.addEventListener('click', () => {
    // A second read must not race a failed first read's protection state.
    if (manualLoadInProgress) return;
    cancelActiveGesture();
    manualLoadInProgress = true;
    syncControls();
    const loadGraphicsGeneration = graphicsGeneration;
    const loadRecoverySession = recoverySession;
    void (async () => {
      try {
        await saveQueue.settled();
        if (hasUnsavedChanges && !window.confirm('目前髮型有未儲存的修改。讀取存檔會取代這些修改，繼續嗎？')) {
          appStatus.textContent = '已取消讀取；保留目前髮型';
          return;
        }
        const revision = saveQueue.revision;
        const restored = await loadPersistedEditor();
        if (graphicsGeneration !== loadGraphicsGeneration || recoverySession !== loadRecoverySession || !graphicsAvailable()) { appStatus.textContent = '畫面中斷，已取消讀取並保留目前髮型'; return; }
        if (saveQueue.revision !== revision) { appStatus.textContent = '讀取期間髮型已改變，保留目前操作'; return; }
        if (!restored?.editor) {
          if (!restored || !storageProtected || !emptyReadRecoveryEligible) {
            if (!storageProtected) appStatus.textContent = '沒有可讀取的有效儲存資料';
            return;
          }
          // readEditorHistory alone does not inspect an orphaned source marker.
          // Verify all IDB keys in one transaction and all legacy local keys;
          // a later write still performs its own atomic token comparisons.
          try {
            const snapshot = await readConflictBackup();
            if (graphicsGeneration !== loadGraphicsGeneration || recoverySession !== loadRecoverySession || !graphicsAvailable() || saveQueue.revision !== revision) {
              appStatus.textContent = '檢查期間髮型或畫面已改變；原有資料已保留';
              return;
            }
            if (!storageProtected || !emptyReadRecoveryEligible || storageConflict) return;
            if (Object.values(snapshot.indexedDb).some((source) => source.kind !== 'missing') ||
                Object.values(snapshot.localStorage).some((source) => source !== null)) {
              emptyReadRecoveryEligible = false;
              showStorageWarning('偵測到本機存檔資料，已繼續暫停儲存以保護資料。');
              return;
            }
            if (!legacyGuardIsCurrent(restored.token.localGuard)) return;
            storageToken = restored.token;
            storageProtected = false;
            storageConflict = false;
            emptyReadRecoveryEligible = false;
            clearStorageWarning();
            appStatus.textContent = '沒有舊存檔；已恢復儲存，目前髮型仍保留';
          } catch {
            showStorageWarning('無法確認本機存檔，已繼續暫停儲存以保護資料。');
          }
          return;
        }
        if (!legacyGuardIsCurrent(restored.token.localGuard)) return;
        // A gesture may have started on the old hairstyle while IndexedDB was
        // loading. It must never commit against the newly adopted hairstyle.
        cancelActiveGesture();
        storageToken = restored.token;
        storageConflict = false;
        hasUnsavedChanges = false;
        editor = restored.editor;
        memoryHasMeaningfulState = true;
        // Clear protection only after a validated snapshot has been accepted and
        // its matching storage token installed; rejected reads stay protected.
        storageProtected = false;
        emptyReadRecoveryEligible = false;
        clearStorageWarning();
        redraw();
        appStatus.textContent = '已讀取本機儲存與操作歷史';
      } finally {
        if (pendingSweep) cancelActiveGesture();
        manualLoadInProgress = false;
        syncControls();
      }
    })();
  });
  document.querySelector<HTMLButtonElement>('#reset')?.addEventListener('click', () => {
    cancelActiveGesture();
    const changed = applyEdit((candidate) => candidate.resetTo(createDemoHairState()), (result) => result);
    if (changed === undefined) return;
    selectedStrandIds.clear();
    selectedId = undefined;
    if (changed) persistState();
    redraw();
    appStatus.textContent = changed ? '已重設樣板，可按 Undo 還原' : '樣板已是初始狀態';
  });
  document.querySelector<HTMLButtonElement>('#front')?.addEventListener('click', () => {
    cancelActiveGesture();
    rotationX = 0;
    rotationY = 0;
    camera.position.set(0, 0.05, 1.35);
    applyViewRotation();
    appStatus.textContent = '已回到正面視角';
  });

  new ResizeObserver(() => {
    if (pendingSweep) { pendingSweepReady = false; syncControls(); }
    paintedSweep = undefined;
    sweepPreviewRevision += 1;
    const { clientWidth, clientHeight } = stage;
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(clientWidth, clientHeight);
    requestRender();
  }).observe(stage);

  const offlineStatus = document.querySelector<HTMLElement>('#offline-status');
  if (offlineStatus) monitorOfflineStatus(offlineStatus);
  redraw();
  appStatus.textContent = '正在讀取本機髮型…';
  const initialRevision = saveQueue.revision;
  void loadPersistedEditor().then((restored) => {
    if (!restored) return;
    if (!legacyGuardIsCurrent(restored.token.localGuard)) return;
    storageToken = restored.token;
    if (!restored.editor || saveQueue.revision !== initialRevision) return;
    editor = restored.editor;
    memoryHasMeaningfulState = true;
    redraw();
    appStatus.textContent = '已自動讀取本機儲存與操作歷史';
  }).finally(() => {
    storageInitialized = true;
    finishInitialStorageRead();
    syncControls();
    if (appStatus.textContent === '正在讀取本機髮型…') redraw();
  });
}

startApp();
