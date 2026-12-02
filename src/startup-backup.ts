import { readConflictBackup } from './conflict-backup';
import { listRecoveryArchives } from './conflict-recovery';

/** Read-only fallback when no WebGL renderer could be created. No editor has
 * been loaded, so never include the default demo hairstyle as saved work. */
export function enableStartupBackup(): void {
  const entry = document.querySelector<HTMLButtonElement>('#backup-conflict');
  const dialog = document.querySelector<HTMLDialogElement>('#backup-dialog');
  const close = document.querySelector<HTMLButtonElement>('#close-conflict-backup');
  const prepare = document.querySelector<HTMLButtonElement>('#prepare-conflict-backup');
  const download = document.querySelector<HTMLAnchorElement>('#download-conflict-backup');
  const recovery = document.querySelector<HTMLButtonElement>('#open-recovery');
  const status = document.querySelector<HTMLElement>('#conflict-backup-status');
  const error = document.querySelector<HTMLElement>('#conflict-backup-error');
  if (!entry || !dialog || !close || !prepare || !download) return;

  let generation = 0;
  let preparing = false;
  let url: string | undefined;
  function clear(): void {
    generation += 1;
    preparing = false;
    prepare!.disabled = false;
    if (url) URL.revokeObjectURL(url);
    url = undefined;
    download!.hidden = true;
    download!.removeAttribute('href');
    if (status) status.textContent = '';
    if (error) { error.hidden = true; error.textContent = ''; }
  }
  entry.hidden = false;
  entry.disabled = false;
  close.disabled = false;
  prepare.disabled = false;
  // The fallback does not install the editing or recovery machinery.
  if (recovery) { recovery.hidden = true; recovery.disabled = true; }
  entry.addEventListener('click', () => {
    if (dialog.open) return;
    clear();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
  close.addEventListener('click', () => {
    clear();
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  });
  dialog.addEventListener('close', () => { if (!dialog.open) clear(); });
  prepare.addEventListener('click', () => {
    if (!dialog.open || preparing) return;
    clear();
    const currentGeneration = generation;
    preparing = true;
    prepare.disabled = true;
    if (status) status.textContent = '正在準備本機備份…';
    void (async () => {
      try {
        const backup = await readConflictBackup();
        const recoveryArchives = await listRecoveryArchives();
        if (currentGeneration !== generation || !dialog.open) return;
        url = URL.createObjectURL(new Blob([JSON.stringify({ ...backup, recoveryArchives }, null, 2)], { type: 'application/json' }));
        download.href = url;
        download.hidden = false;
        if (status) status.textContent = '備份已準備好，請按「下載備份」。';
      } catch (cause) {
        if (currentGeneration !== generation || !dialog.open) return;
        if (status) status.textContent = '';
        if (error) {
          error.textContent = cause instanceof Error ? cause.message : '無法準備本機備份，資料未作修改。';
          error.hidden = false;
        }
      } finally {
        if (currentGeneration === generation) { preparing = false; prepare.disabled = false; }
      }
    })();
  });
  window.addEventListener('pagehide', clear);
}
