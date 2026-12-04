import * as FileSystem from 'expo-file-system/legacy';

// ── PDF gardés sur le téléphone (licence, reçus…) ─────────────────────────────
// documentDirectory (et non cacheDirectory) : le système ne le vide pas, la
// licence reste donc consultable hors ligne. Un fichier par URL : si le
// document est régénéré, son URL (jeton) change et il est retéléchargé.

const PDF_DIR = `${FileSystem.documentDirectory}offline-pdf/`;
const PDFJS_DIR = `${FileSystem.documentDirectory}pdfjs-3.11.174/`;
const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';

function hash(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

export function pdfPathFor(url: string): string {
  return `${PDF_DIR}${hash(url)}.pdf`;
}

async function exists(path: string): Promise<boolean> {
  try { return (await FileSystem.getInfoAsync(path)).exists; } catch { return false; }
}

/** Chemin local du PDF s'il est déjà sur le téléphone, sinon null. */
export async function getOfflinePdf(url: string): Promise<string | null> {
  const p = pdfPathFor(url);
  return (await exists(p)) ? p : null;
}

/** Télécharge le PDF sur le téléphone s'il n'y est pas encore. */
export async function ensureOfflinePdf(url: string): Promise<string> {
  const dest = pdfPathFor(url);
  if (await exists(dest)) return dest;
  await FileSystem.makeDirectoryAsync(PDF_DIR, { intermediates: true }).catch(() => {});
  const tmp = `${dest}.part`;
  const res = await FileSystem.downloadAsync(url, tmp);
  if (res.status !== 200) {
    await FileSystem.deleteAsync(tmp, { idempotent: true });
    throw new Error(`HTTP ${res.status}`);
  }
  await FileSystem.moveAsync({ from: tmp, to: dest });
  return dest;
}

// ── Moteur d'affichage PDF (pdf.js) ───────────────────────────────────────────
// La visionneuse le chargeait depuis Internet à chaque ouverture : hors ligne,
// même un PDF déjà sur le téléphone ne s'affichait pas. On le télécharge une
// fois et on l'insère directement dans la page de la visionneuse.

const PDFJS_FILES = ['pdf.min.js', 'pdf.worker.min.js'] as const;

export async function ensurePdfEngine(): Promise<void> {
  await FileSystem.makeDirectoryAsync(PDFJS_DIR, { intermediates: true }).catch(() => {});
  for (const f of PDFJS_FILES) {
    const dest = PDFJS_DIR + f;
    if (await exists(dest)) continue;
    const tmp = `${dest}.part`;
    const res = await FileSystem.downloadAsync(`${PDFJS_CDN}/${f}`, tmp);
    if (res.status !== 200) {
      await FileSystem.deleteAsync(tmp, { idempotent: true });
      throw new Error(`pdf.js HTTP ${res.status}`);
    }
    await FileSystem.moveAsync({ from: tmp, to: dest });
  }
}

/** Code de pdf.js (worker puis bibliothèque) s'il est sur le téléphone. */
export async function loadPdfEngine(): Promise<{ worker: string; lib: string } | null> {
  try {
    const [worker, lib] = await Promise.all(PDFJS_FILES.slice().reverse().map(f =>
      FileSystem.readAsStringAsync(PDFJS_DIR + f)));
    if (!worker || !lib) return null;
    return { worker, lib };
  } catch { return null; }
}
