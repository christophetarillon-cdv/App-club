import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

// ── Fichiers média gardés sur le téléphone (vidéos, audios) ──────────────────
// À l'ouverture, le fichier est enregistré entier sur le téléphone puis lu
// depuis ce fichier : les relectures (et les retours en arrière) ne coûtent
// plus de bande passante Firebase, et le média reste lisible sans réseau.
// (Le cache intégré d'expo-video ne permettait pas la relecture hors ligne
// sur iPhone.)
// Limites, pour ne pas encombrer le téléphone :
//  - un fichier est supprimé 30 jours après sa dernière lecture ;
//  - au-delà du plafond (300 Mo vidéos, 100 Mo audios), on supprime ceux lus
//    il y a le plus longtemps.

const EXPIRE_MS = 30 * 24 * 60 * 60 * 1000;

interface Entry { url: string; file: string; size: number; lastViewed: number; }
type Index = Record<string, Entry>; // clé = id du média

export interface MediaDownload { promise: Promise<string>; cancel: () => void; }

export function createMediaCache(opts: { folder: string; indexKey: string; maxBytes: number }) {
  const DIR = `${FileSystem.documentDirectory}${opts.folder}/`;
  const INDEX_KEY = opts.indexKey;
  const MAX_BYTES = opts.maxBytes;

  async function readIndex(): Promise<Index> {
    try { return JSON.parse((await AsyncStorage.getItem(INDEX_KEY)) || '{}') as Index; } catch { return {}; }
  }
  async function writeIndex(idx: Index) {
    try { await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(idx)); } catch { /* best-effort */ }
  }
  async function removeEntry(idx: Index, id: string) {
    const e = idx[id];
    if (e) await FileSystem.deleteAsync(e.file, { idempotent: true }).catch(() => {});
    delete idx[id];
  }
  async function fileExists(path: string) {
    try { return (await FileSystem.getInfoAsync(path)).exists; } catch { return false; }
  }

  /** Supprime les fichiers non lus depuis 30 jours, puis applique le plafond. */
  async function enforceLimits(idx: Index, keepId?: string) {
    const now = Date.now();
    for (const [id, e] of Object.entries(idx)) {
      if (id !== keepId && now - e.lastViewed > EXPIRE_MS) await removeEntry(idx, id);
    }
    let total = Object.values(idx).reduce((s, e) => s + e.size, 0);
    const oldestFirst = Object.entries(idx)
      .filter(([id]) => id !== keepId)
      .sort((a, b) => a[1].lastViewed - b[1].lastViewed);
    for (const [id, e] of oldestFirst) {
      if (total <= MAX_BYTES) break;
      total -= e.size;
      await removeEntry(idx, id);
    }
  }

  let started: Promise<void> | null = null;
  /** Au démarrage : nettoyage des fichiers expirés. */
  function configure(): Promise<void> {
    if (started) return started;
    started = (async () => {
      const idx = await readIndex();
      await enforceLimits(idx);
      await writeIndex(idx);
    })().catch(e => console.warn('[mediaCache] cleanup', opts.folder, e));
    return started;
  }

  /** Fichier local de CETTE version du média (null si absent). */
  async function getLocal(mediaId: string, url: string): Promise<string | null> {
    const idx = await readIndex();
    const e = idx[mediaId];
    if (!e || e.url !== url) return null;
    if (!(await fileExists(e.file))) { delete idx[mediaId]; await writeIndex(idx); return null; }
    e.lastViewed = Date.now();
    await writeIndex(idx);
    return e.file;
  }

  async function hasLocal(mediaId: string, url: string): Promise<boolean> {
    const e = (await readIndex())[mediaId];
    return !!e && e.url === url && (await fileExists(e.file));
  }


  /**
   * Télécharge le média sur le téléphone. `cancel` (fermeture du lecteur avant
   * la fin) arrête le transfert et supprime le fichier partiel.
   */
  function download(mediaId: string, url: string, onProgress: (p: number) => void): MediaDownload {
    const ext = (url.split('?')[0].match(/\.(\w{2,4})$/)?.[1] ?? 'bin').toLowerCase();
    const file = `${DIR}${mediaId.replace(/[^\w-]/g, '_')}_${Date.now()}.${ext}`;
    const tmp = `${file}.part`;
    let cancelled = false;
    const dl = FileSystem.createDownloadResumable(url, tmp, {}, ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
      if (totalBytesExpectedToWrite > 0) onProgress(totalBytesWritten / totalBytesExpectedToWrite);
    });
    const promise = (async () => {
      await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});
      const res = await dl.downloadAsync();
      if (cancelled || !res) throw new Error('cancelled');
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      await FileSystem.moveAsync({ from: tmp, to: file });
      const info = await FileSystem.getInfoAsync(file);
      const idx = await readIndex();
      if (idx[mediaId]) await removeEntry(idx, mediaId); // ancienne version
      idx[mediaId] = { url, file, size: info.exists ? info.size ?? 0 : 0, lastViewed: Date.now() };
      await enforceLimits(idx, mediaId);
      await writeIndex(idx);
      return file;
    })().catch(async e => {
      await FileSystem.deleteAsync(tmp, { idempotent: true }).catch(() => {});
      throw e;
    });
    return {
      promise,
      cancel: () => {
        cancelled = true;
        dl.pauseAsync().catch(() => {}).finally(() => FileSystem.deleteAsync(tmp, { idempotent: true }).catch(() => {}));
      },
    };
  }

  return { configure, getLocal, hasLocal, download };
}
