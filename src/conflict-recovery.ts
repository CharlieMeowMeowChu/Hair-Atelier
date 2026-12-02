import { HairEditor, parseEditorHistory, parseHairState, type EditorHistory } from './hair-core';
import { canRenderHistory } from './runtime-budget';
import {
  legacyLocalStorageKeys, legacySnapshotMatches, makeLegacyGuard, type LegacyLocalGuard, type LegacyLocalSnapshot,
  StorageConflictError,
} from './indexeddb-storage';
import type { BackupIndexedDbValue, ConflictBackup } from './conflict-backup';

const databaseName = 'hair-atelier';
const storeName = 'editor-history';
const archivePrefix = 'conflict-archive-v1:';
const indexedKeys = ['current-v4', 'current-v3', 'current-v2', 'localstorage-source-v1'] as const;
class MissingRecoveryDatabaseError extends Error {}
type IndexedSourceKey = 'current-v4' | 'current-v3' | 'current-v2';
type LocalSourceKey = typeof legacyLocalStorageKeys[number];

export type RecoverySource =
  | { readonly kind: 'indexedDb'; readonly key: IndexedSourceKey }
  | { readonly kind: 'localStorage'; readonly key: LocalSourceKey }
  | { readonly kind: 'memory' };

export type RecoveryChoice =
  | { readonly source: RecoverySource }
  | { readonly source: RecoverySource; readonly archiveId: string; readonly archiveCreatedAt: string; readonly archive: ConflictBackup };

export interface RecoveryArchive {
  readonly id: string;
  /** Time the backup was created, not the age of any included hairstyle. */
  readonly createdAt: string;
  readonly backup: ConflictBackup;
}

export interface RecoveryCandidate {
  readonly id: string;
  readonly choice: RecoveryChoice;
  readonly label: string;
  readonly strandCount: number;
  readonly undoCount: number;
  readonly redoCount: number;
  /** Strand summaries describe content, never which copy is newer. */
  readonly strands: readonly { readonly id: string; readonly lengthMeters: number; readonly curlCount: number }[];
}

export interface RecoveryResult {
  readonly history: EditorHistory;
  readonly guard: LegacyLocalGuard;
  readonly archiveId: string;
  /** True means an old page changed localStorage during or after the commit. */
  readonly legacyChanged: boolean;
}

type StoredArchive = { readonly format: 'hair-atelier-recovery-archive'; readonly version: 1; readonly createdAt: string; readonly backup: ConflictBackup };

function isEntry(value: unknown): value is BackupIndexedDbValue {
  if (!value || typeof value !== 'object') return false;
  const entry = value as { kind?: unknown; value?: unknown };
  return entry.kind === 'missing' || entry.kind === 'undefined' || entry.kind === 'null' ||
    (entry.kind === 'string' && typeof entry.value === 'string');
}

function isBackup(value: unknown): value is ConflictBackup {
  if (!value || typeof value !== 'object') return false;
  const backup = value as Partial<ConflictBackup>;
  if (backup.format !== 'hair-atelier-conflict-backup' || backup.version !== 1 || typeof backup.createdAt !== 'string' ||
      !backup.indexedDb || !backup.localStorage || (backup.memoryHistory !== undefined && typeof backup.memoryHistory !== 'string')) return false;
  return indexedKeys.every((key) => isEntry(backup.indexedDb?.[key])) && legacyLocalStorageKeys.every((key) => {
    const item = backup.localStorage?.[key];
    return item === null || typeof item === 'string';
  });
}

function localSnapshot(backup: ConflictBackup): LegacyLocalSnapshot {
  return [backup.localStorage[legacyLocalStorageKeys[0]], backup.localStorage[legacyLocalStorageKeys[1]], backup.localStorage[legacyLocalStorageKeys[2]]];
}

function sourceText(backup: ConflictBackup, source: RecoverySource): string | undefined {
  if (source.kind === 'memory') return backup.memoryHistory;
  if (source.kind === 'localStorage') return legacyLocalStorageKeys.includes(source.key) ? backup.localStorage[source.key] ?? undefined : undefined;
  if (source.kind === 'indexedDb' && ['current-v4', 'current-v3', 'current-v2'].includes(source.key)) {
    const entry = backup.indexedDb[source.key];
    return entry.kind === 'string' ? entry.value : undefined;
  }
  return undefined;
}

function safeHistory(value: string | undefined, source: RecoverySource): EditorHistory | undefined {
  if (value === undefined) return undefined;
  const parsed = parseEditorHistory(value);
  // Only the original single-state key is allowed to omit command history.
  // A damaged history must not silently fall back to unrelated state fields.
  const state = !parsed && source.kind === 'localStorage' && source.key === legacyLocalStorageKeys[2] ? parseHairState(value) : undefined;
  const history = parsed ?? (state ? new HairEditor(state).exportHistory() : undefined);
  return history && canRenderHistory(history) ? history : undefined;
}

function sourceLabel(source: RecoverySource): string {
  if (source.kind === 'memory') return '本頁目前髮型';
  if (source.kind === 'indexedDb') return ({ 'current-v4': '目前本機存檔', 'current-v3': '較早的本機存檔 v3', 'current-v2': '較早的本機存檔 v2' })[source.key];
  return source.key === legacyLocalStorageKeys[2] ? '舊版單一髮型' : `舊版存檔 ${source.key.endsWith('.v2') ? 'v2' : 'v1'}`;
}

const sources: readonly RecoverySource[] = [
  { kind: 'indexedDb', key: 'current-v4' }, { kind: 'indexedDb', key: 'current-v3' }, { kind: 'indexedDb', key: 'current-v2' },
  ...legacyLocalStorageKeys.map((key) => ({ kind: 'localStorage' as const, key })), { kind: 'memory' },
];

/** No source is assumed newer: only validated, renderable alternatives appear. */
export function enumerateRecoveryCandidates(snapshot: ConflictBackup, archives: readonly RecoveryArchive[]): RecoveryCandidate[] {
  if (!isBackup(snapshot)) throw new Error('存檔資料無法安全檢查');
  const candidates: RecoveryCandidate[] = [];
  function append(backup: ConflictBackup, archive?: RecoveryArchive): void {
    for (const source of sources) {
      const history = safeHistory(sourceText(backup, source), source);
      if (!history) continue;
      const suffix = source.kind === 'memory' ? 'memory' : `${source.kind}:${source.key}`;
      const choice: RecoveryChoice = archive ? { archiveId: archive.id, archiveCreatedAt: archive.createdAt, archive: archive.backup, source } : { source };
      candidates.push({
        id: archive ? `archive:${archive.id}:${suffix}` : `current:${suffix}`,
        choice,
        label: archive ? `備份 ${archive.createdAt}：${sourceLabel(source)}` : sourceLabel(source),
        strandCount: history.current.strands.length,
        undoCount: history.undo.length,
        redoCount: history.redo.length,
        strands: history.current.strands.map((strand) => ({ id: strand.id, lengthMeters: strand.length, curlCount: strand.curls.length })),
      });
    }
  }
  append(snapshot);
  for (const archive of archives) {
    if (!archive.id.startsWith(archivePrefix) || !isBackup(archive.backup) || typeof archive.createdAt !== 'string') throw new Error('本機備份無法安全讀取');
    append(archive.backup, archive);
  }
  return candidates;
}

function openExistingDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    let creating = false;
    let settled = false;
    // An open queued behind a blocked deletion may never receive onblocked.
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('讀取本機存檔逾時，請關閉其他頁面後重試'));
    }, 10_000);
    request.onupgradeneeded = () => { creating = true; request.transaction?.abort(); };
    request.onblocked = () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('本機存檔被其他頁面封鎖')); } };
    request.onerror = () => {
      if (!settled) { settled = true; clearTimeout(timer); reject(creating ? new MissingRecoveryDatabaseError('沒有可恢復的本機資料庫') : request.error ?? new Error('本機存檔無法開啟')); }
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      clearTimeout(timer);
      if (!request.result.objectStoreNames.contains(storeName)) { request.result.close(); reject(new Error('本機存檔結構無法讀取')); return; }
      resolve(request.result);
    };
  });
}

function isStoredArchive(value: unknown): value is StoredArchive {
  if (!value || typeof value !== 'object') return false;
  const archive = value as Partial<StoredArchive>;
  return archive.format === 'hair-atelier-recovery-archive' && archive.version === 1 && typeof archive.createdAt === 'string' && isBackup(archive.backup);
}

/** Read all retained backups; an invalid record is reported, never discarded. */
export async function listRecoveryArchives(): Promise<RecoveryArchive[]> {
  let database: IDBDatabase;
  try { database = await openExistingDatabase(); }
  catch (error) { if (error instanceof MissingRecoveryDatabaseError) return []; throw error; }
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).openCursor(IDBKeyRange.bound(archivePrefix, `${archivePrefix}\uffff`));
      const records: RecoveryArchive[] = [];
      let invalid = false;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (typeof cursor.key !== 'string' || !isStoredArchive(cursor.value)) invalid = true;
        else records.push({ id: cursor.key, createdAt: cursor.value.createdAt, backup: cursor.value.backup });
        cursor.continue();
      };
      transaction.oncomplete = () => invalid ? reject(new Error('本機備份無法安全讀取')) : resolve(records);
      transaction.onabort = () => reject(transaction.error ?? new Error('讀取本機備份中斷'));
      transaction.onerror = () => reject(transaction.error ?? new Error('讀取本機備份失敗'));
    });
  } finally { database.close(); }
}

function sameEntry(expected: BackupIndexedDbValue, exists: boolean, actual: unknown): boolean {
  if (expected.kind === 'missing') return !exists;
  if (!exists) return false;
  if (expected.kind === 'undefined') return actual === undefined;
  if (expected.kind === 'null') return actual === null;
  return typeof actual === 'string' && actual === expected.value;
}

/**
 * The player chooses a validated source. All original sources and any unsaved
 * in-memory history are archived before changing v4, in the same transaction.
 * localStorage cannot be locked by IndexedDB and is rechecked after commit.
 */
export async function resolveConflict(expected: ConflictBackup, selected: RecoveryChoice): Promise<RecoveryResult> {
  if (!isBackup(expected)) throw new Error('存檔資料無法安全檢查');
  const snapshot = structuredClone(expected);
  const choice = structuredClone(selected);
  const archived = 'archiveId' in choice;
  if (archived && (!choice.archiveId.startsWith(archivePrefix) || typeof choice.archiveCreatedAt !== 'string' || !isBackup(choice.archive))) throw new Error('本機備份無法安全讀取');
  const source = archived ? choice.archive : snapshot;
  const history = safeHistory(sourceText(source, choice.source), choice.source);
  if (!history) throw new Error('所選存檔無法安全讀取');
  const guard = await makeLegacyGuard(localSnapshot(snapshot), true);
  if (!legacySnapshotMatches(guard)) throw new StorageConflictError('舊版存檔已改變，請重新選擇');
  const archiveId = `${archivePrefix}${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const record: StoredArchive = { format: 'hair-atelier-recovery-archive', version: 1, createdAt: new Date().toISOString(), backup: snapshot };
  const serialized = JSON.stringify(history);
  const database = await openExistingDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const checks = indexedKeys.map((key) => ({ key, keyRequest: store.getKey(key), valueRequest: store.get(key) }));
      const archiveRequest = archived ? store.get(choice.archiveId) : undefined;
      // Requests are queued in order; this final request executes only after
      // every value above has been read inside the same transaction.
      const last = store.getKey('current-v4');
      let failure: Error | undefined;
      last.onsuccess = () => {
        try {
          for (const { key, keyRequest, valueRequest } of checks) {
            if (!sameEntry(snapshot.indexedDb[key], keyRequest.result !== undefined, valueRequest.result)) throw new StorageConflictError('本機存檔已改變，請重新選擇');
          }
          if (!legacySnapshotMatches(guard)) throw new StorageConflictError('舊版存檔已改變，請重新選擇');
          if (archived) {
            const actual: unknown = archiveRequest?.result;
            if (!isStoredArchive(actual) || actual.createdAt !== choice.archiveCreatedAt || JSON.stringify(actual.backup) !== JSON.stringify(choice.archive)) throw new StorageConflictError('本機備份已改變，請重新選擇');
          }
          // add, rather than put: an ID collision aborts without replacing a backup.
          store.add(record, archiveId);
          store.put(serialized, 'current-v4');
          store.put(guard.digest, 'localstorage-source-v1');
        } catch (error) {
          failure = error instanceof Error ? error : new Error('無法安全還原存檔');
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('還原已中止，原有資料保留'));
      transaction.onerror = () => { /* onabort reports a failed transaction after rollback. */ };
    });
  } finally { database.close(); }
  return { history, guard, archiveId, legacyChanged: !legacySnapshotMatches(guard) };
}
