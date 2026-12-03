// ── Licences FFDanse ──────────────────────────────────────────────────────────
// L'extranet FFDanse fournit, par structure, un seul PDF contenant une page par
// licencié (lettre du président + carte de licence avec nom, prénom, date de
// naissance, numéro de danseur, structure, validité). Le club a plusieurs
// structures affiliées : il y a donc plusieurs fichiers par saison.
//
// importFfdanseLicences découpe le PDF page par page, rattache chaque page à
// un danseur et publie la licence dans « Mes documents » (collection
// `documents`, type 'licence'). Les pages non rattachées sont conservées dans
// le rapport d'import pour un rattachement manuel (assignFfdanseLicence).
//
// Les fiches `dancers` ne sont volontairement PAS modifiées : chaque écriture
// sur un danseur déclenche syncDancerGoogleContact, et 160 écritures d'un coup
// saturaient le quota de l'API Google Contacts.

import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { PDFDocument } from 'pdf-lib';
import * as crypto from 'crypto';

// pdfjs 1.10 embarqué par pdf-parse : CommonJS, fonctionne tel quel dans Node
// (pdfjs-dist récent est ESM-only et ne passe pas dans le bundle esbuild cjs).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfjs = require('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js');

const REGION = 'europe-west3';
const PAGE_KEY = '/admin/licences';
const MAX_PDF_BYTES = 8 * 1024 * 1024;

const getDb = () => admin.firestore();

export interface ParsedLicencePage {
  page: number; // 1-based
  lastName: string;
  firstName: string;
  birthDate: string | null; // dd/mm/yyyy
  licenceNumber: string | null;
  structure: string | null;
  role: string | null;
  validUntil: string | null; // dd/mm/yyyy
  licenceType: string | null; // ex : "LICENCE A"
}

interface Candidate { id: string; name: string; birthDate: string | null }

export interface ImportPageResult extends ParsedLicencePage {
  dancerId: string | null;
  dancerName: string | null;
  matchedBy: 'numero' | 'nom+naissance' | 'nom' | 'manuel' | null;
  note: string | null;
  candidates: Candidate[];
  pagePath: string;
  pageUrl?: string;
}

interface DancerLite {
  id: string;
  accountId: string;
  firstName: string;
  lastName: string;
  birthDates: string[]; // dd/mm/yyyy (Paris + UTC, voir formatBirthDates)
  licenceNumber: string | null;
}

// ── Permissions ───────────────────────────────────────────────────────────────
async function assertLicencesPageAccess(uid: string | undefined) {
  if (!uid) throw new HttpsError('unauthenticated', 'Connexion requise.');
  const db = getDb();
  const accountSnap = await db.doc(`accounts/${uid}`).get();
  const accountData = accountSnap.data() ?? {};
  const dancerIds: string[] = accountData.dancerIds ?? [];
  const dancerSnaps = await Promise.all(dancerIds.slice(0, 5).map(id => db.doc(`dancers/${id}`).get()));
  const roles: string[] = [
    ...((accountData.roles as string[]) ?? []),
    ...dancerSnaps.flatMap(s => (s.exists ? ((s.data()!.roles as string[]) ?? []) : [])),
  ];
  if (roles.includes('admin')) return;
  const settingsSnap = await db.doc('appSettings/main').get();
  const perms = (settingsSnap.data()?.pagePermissions ?? {}) as Record<string, string[]>;
  const allowed = perms[PAGE_KEY] ?? ['admin'];
  if (!roles.some(r => allowed.includes(r))) {
    throw new HttpsError('permission-denied', 'Accès refusé.');
  }
}

// ── Extraction du texte ───────────────────────────────────────────────────────
function field(text: string, label: string): string | null {
  const m = text.match(new RegExp(`${label}\\s*:\\s*([^\\n]*)`));
  const v = m?.[1]?.replace(/\s+/g, ' ').trim();
  return v ? v : null;
}

export function parseLicencePageText(text: string, page: number): ParsedLicencePage | null {
  const lastName = field(text, 'Nom');
  const firstName = field(text, 'Prénom');
  if (!lastName || !firstName) return null;
  const validUntil = text.match(/valable jusqu.au\s*(\d{2}\/\d{2}\/\d{4})/)?.[1] ?? null;
  // Le libellé est imprimé deux fois côte à côte (« LICENCE ALICENCE A »).
  const licenceTypeCode = text.match(/LICENCE[ \t]+([A-Z0-9]{1,3})(?=LICENCE|\b)/)?.[1];
  const licenceType = licenceTypeCode ? `Licence ${licenceTypeCode}` : null;
  return {
    page,
    lastName,
    firstName,
    birthDate: field(text, 'Date de naissance')?.match(/\d{2}\/\d{2}\/\d{4}/)?.[0] ?? null,
    licenceNumber: field(text, 'Numéro de danseur'),
    structure: field(text, 'Structure'),
    role: field(text, 'Fonction'),
    validUntil,
    licenceType,
  };
}

async function extractPages(bytes: Uint8Array): Promise<(ParsedLicencePage | null)[]> {
  const doc = await pdfjs.getDocument({ data: bytes });
  const out: (ParsedLicencePage | null)[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    let lastY: number | undefined;
    for (const item of content.items as { str: string; transform: number[] }[]) {
      if (lastY !== undefined && item.transform[5] !== lastY) text += '\n';
      text += item.str;
      lastY = item.transform[5];
    }
    out.push(parseLicencePageText(text, n));
  }
  doc.destroy?.();
  return out;
}

// ── Rattachement ──────────────────────────────────────────────────────────────
export function normalizeName(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pad(n: number) { return String(n).padStart(2, '0'); }

function parseFrDate(s: string): number | null {
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : null;
}

// Écart en jours entre la date de la licence et la plus proche des dates de
// la fiche (null si l'une des deux manque).
function birthGapDays(licenceDate: string | null, dancerDates: string[]): number | null {
  const ref = licenceDate ? parseFrDate(licenceDate) : null;
  if (ref === null) return null;
  const gaps = dancerDates.map(parseFrDate).filter((t): t is number => t !== null).map(t => Math.abs(t - ref) / 86_400_000);
  return gaps.length ? Math.min(...gaps) : null;
}

// Les dates de naissance ont été saisies selon les cas à minuit Paris ou à
// minuit UTC : on accepte les deux lectures pour ne pas rater un rattachement.
function formatBirthDates(ts: admin.firestore.Timestamp | undefined): string[] {
  if (!ts?.toDate) return [];
  const d = ts.toDate();
  const paris = d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric' });
  const utc = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return [...new Set([paris, utc])];
}

async function loadDancers(): Promise<DancerLite[]> {
  const snap = await getDb().collection('dancers').get();
  return snap.docs
    .filter(d => d.data().isDeleted !== true)
    .map(d => {
      const data = d.data();
      return {
        id: d.id,
        accountId: data.accountId as string,
        firstName: (data.firstName as string) ?? '',
        lastName: (data.lastName as string) ?? '',
        birthDates: formatBirthDates(data.birthDate),
        licenceNumber: null,
      };
    })
    .filter(d => !!d.accountId);
}

// Numéros de licence déjà connus (imports précédents, toutes saisons) : le
// numéro FFDanse d'un danseur ne change pas d'une saison à l'autre, c'est la
// clé la plus fiable une fois un premier rattachement fait (même manuel).
async function loadKnownLicenceNumbers(): Promise<Map<string, string>> {
  const snap = await getDb().collection('documents').where('type', '==', 'licence').get();
  const map = new Map<string, string>();
  for (const d of snap.docs) {
    const n = d.data().licenceNumber as string | undefined;
    const dancerId = d.data().dancerId as string | undefined;
    if (n && dancerId) map.set(n.toLowerCase(), dancerId);
  }
  return map;
}

function toCandidate(d: DancerLite): Candidate {
  return { id: d.id, name: `${d.firstName} ${d.lastName}`.trim(), birthDate: d.birthDates[0] ?? null };
}

export function matchPage(
  p: ParsedLicencePage,
  dancers: DancerLite[],
  knownNumbers: Map<string, string>,
): Pick<ImportPageResult, 'dancerId' | 'matchedBy' | 'candidates' | 'note'> {
  const byId = new Map(dancers.map(d => [d.id, d]));
  if (p.licenceNumber) {
    const known = knownNumbers.get(p.licenceNumber.toLowerCase());
    if (known && byId.has(known)) return { dancerId: known, matchedBy: 'numero', candidates: [], note: null };
  }

  const ln = normalizeName(p.lastName);
  const fn = normalizeName(p.firstName);
  const sameName = dancers.filter(d => normalizeName(d.lastName) === ln && normalizeName(d.firstName) === fn);
  const gap = (d: DancerLite) => birthGapDays(p.birthDate, d.birthDates);
  const birthOk = (d: DancerLite) => gap(d) === 0;

  const exact = sameName.filter(birthOk);
  if (exact.length === 1) return { dancerId: exact[0].id, matchedBy: 'nom+naissance', candidates: [], note: null };
  if (exact.length > 1) {
    return { dancerId: null, matchedBy: null, candidates: exact.map(toCandidate), note: 'Plusieurs fiches identiques (doublon ?)' };
  }

  // Date décalée d'un jour (fuseau horaire à la saisie/import) : même personne.
  const nearBirth = sameName.filter(d => gap(d) === 1);
  if (nearBirth.length === 1) {
    return { dancerId: nearBirth[0].id, matchedBy: 'nom+naissance', candidates: [], note: 'Date de naissance décalée d\'un jour sur la fiche' };
  }

  // Seule fiche plausible = même nom sans date de naissance, les autres
  // homonymes ayant une date clairement différente.
  const noBirth = sameName.filter(d => d.birthDates.length === 0);
  if (nearBirth.length === 0 && noBirth.length === 1) {
    return { dancerId: noBirth[0].id, matchedBy: 'nom', candidates: [], note: 'Date de naissance absente de la fiche' };
  }
  if (sameName.length > 0) {
    return {
      dancerId: null, matchedBy: null, candidates: sameName.map(toCandidate),
      note: sameName.length === 1 ? 'Date de naissance différente sur la fiche' : 'Plusieurs danseurs portent ce nom',
    };
  }

  // Aucun nom identique : suggestions (même nom de famille, ou même date de
  // naissance avec un nom/prénom proche) — jamais de rattachement automatique.
  const suggestions = dancers.filter(d =>
    normalizeName(d.lastName) === ln ||
    ((gap(d) ?? 99) <= 1 && (normalizeName(d.firstName) === fn || normalizeName(d.lastName).includes(ln) || ln.includes(normalizeName(d.lastName)))),
  );
  return { dancerId: null, matchedBy: null, candidates: suggestions.slice(0, 6).map(toCandidate), note: 'Aucun danseur trouvé à ce nom' };
}

// ── Stockage ──────────────────────────────────────────────────────────────────
async function uploadPdf(path: string, bytes: Uint8Array): Promise<string> {
  const bucket = admin.storage().bucket();
  const token = crypto.randomUUID();
  await bucket.file(path).save(Buffer.from(bytes), {
    contentType: 'application/pdf',
    metadata: { metadata: { firebaseStorageDownloadTokens: token } },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

function safe(s: string) {
  return normalizeName(s).replace(/ /g, '-').slice(0, 40) || 'danseur';
}

function licenceDocId(seasonId: string, dancerId: string) {
  return `licence_${seasonId}_${dancerId}`;
}

// Publie (ou remplace) la licence d'un danseur pour une saison.
async function publishLicence(
  page: ImportPageResult,
  dancer: { id: string; accountId: string; firstName: string; lastName: string },
  pageBytes: Uint8Array,
  season: { id: string; label: string },
  importId: string,
) {
  const fileName = `licence-ffdanse-${safe(season.label)}-${safe(`${dancer.firstName} ${dancer.lastName}`)}.pdf`;
  const storagePath = `documents/${dancer.accountId}/licences/${season.id}-${dancer.id}.pdf`;
  const fileUrl = await uploadPdf(storagePath, pageBytes);
  await getDb().doc(`documents/${licenceDocId(season.id, dancer.id)}`).set({
    userId: dancer.accountId,
    visibleUserIds: [],
    dancerId: dancer.id,
    type: 'licence',
    fileUrl,
    fileName,
    storagePath,
    relatedId: importId,
    relatedPage: page.page,
    memberName: `${dancer.firstName} ${dancer.lastName}`.trim(),
    seasonId: season.id,
    seasonLabel: season.label,
    licenceNumber: page.licenceNumber,
    licenceStructure: page.structure,
    licenceValidUntil: page.validUntil,
    licenceType: page.licenceType,
    generatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

async function unpublishLicence(seasonId: string, dancerId: string, importId: string) {
  const ref = getDb().doc(`documents/${licenceDocId(seasonId, dancerId)}`);
  const snap = await ref.get();
  if (!snap.exists || snap.data()!.relatedId !== importId) return;
  const storagePath = snap.data()!.storagePath as string | undefined;
  if (storagePath) await admin.storage().bucket().file(storagePath).delete({ ignoreNotFound: true });
  await ref.delete();
}

async function loadSeason(seasonId: string) {
  const snap = await getDb().doc(`seasons/${seasonId}`).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Saison introuvable.');
  return { id: snap.id, label: (snap.data()!.label as string) ?? snap.id };
}

async function downloadBytes(path: string): Promise<Uint8Array> {
  const [buf] = await admin.storage().bucket().file(path).download();
  return new Uint8Array(buf);
}

// Un nouvel import d'une structure remplace les précédents de la même saison :
// on supprime leurs rapports, leurs pages, et les licences qu'ils avaient
// publiées et que le nouvel import n'a pas republiées (ex : rattachement
// erroné corrigé depuis).
async function replaceOlderImports(importId: string, seasonId: string, structures: string[]) {
  if (structures.length === 0) return;
  const db = getDb();
  const snap = await db.collection('licenceImports').where('seasonId', '==', seasonId).get();
  const older = snap.docs.filter(d =>
    d.id !== importId &&
    ((d.data().structures as string[]) ?? []).some(s => structures.includes(s)),
  );
  for (const old of older) {
    const docs = await db.collection('documents').where('relatedId', '==', old.id).get();
    for (const d of docs.docs) {
      if (d.data().type !== 'licence') continue;
      const storagePath = d.data().storagePath as string | undefined;
      if (storagePath) await admin.storage().bucket().file(storagePath).delete({ ignoreNotFound: true });
      await d.ref.delete();
    }
    await admin.storage().bucket().deleteFiles({ prefix: `licence-imports/${old.id}/` });
    await old.ref.delete();
    console.log(`[importFfdanseLicences] import ${old.id} remplacé par ${importId} (${docs.size} licences retirées)`);
  }
}

// ── importFfdanseLicences ─────────────────────────────────────────────────────
export const importFfdanseLicences = onCall(
  { region: REGION, memory: '1GiB', timeoutSeconds: 540 },
  async (request) => {
    await assertLicencesPageAccess(request.auth?.uid);
    const { seasonId, fileName, pdfBase64 } = (request.data ?? {}) as {
      seasonId?: string; fileName?: string; pdfBase64?: string;
    };
    if (!seasonId || !pdfBase64) throw new HttpsError('invalid-argument', 'Saison et fichier requis.');
    const bytes = new Uint8Array(Buffer.from(pdfBase64, 'base64'));
    if (bytes.length === 0 || bytes.length > MAX_PDF_BYTES) {
      throw new HttpsError('invalid-argument', 'Fichier vide ou trop volumineux (8 Mo max).');
    }
    const season = await loadSeason(seasonId);

    let parsed: (ParsedLicencePage | null)[];
    let source: PDFDocument;
    try {
      parsed = await extractPages(bytes);
      source = await PDFDocument.load(bytes);
    } catch (e) {
      console.error('[importFfdanseLicences] PDF illisible', e);
      throw new HttpsError('invalid-argument', 'PDF illisible.');
    }
    const licencePages = parsed.filter((p): p is ParsedLicencePage => !!p);
    if (licencePages.length === 0) {
      throw new HttpsError('invalid-argument', 'Aucune licence FFDanse reconnue dans ce PDF.');
    }

    const db = getDb();
    const importRef = db.collection('licenceImports').doc();
    const importId = importRef.id;
    const [dancers, knownNumbers] = await Promise.all([loadDancers(), loadKnownLicenceNumbers()]);
    const dancerById = new Map(dancers.map(d => [d.id, d]));

    // Rattachement, en écartant un même danseur rattaché à deux pages.
    const results: ImportPageResult[] = [];
    const used = new Map<string, number>();
    for (const p of licencePages) {
      const m = matchPage(p, dancers, knownNumbers);
      let { dancerId, matchedBy, note } = m;
      if (dancerId && used.has(dancerId)) {
        note = `Danseur déjà rattaché à la page ${used.get(dancerId)}`;
        dancerId = null; matchedBy = null;
      }
      if (dancerId) used.set(dancerId, p.page);
      const d = dancerId ? dancerById.get(dancerId)! : null;
      results.push({
        ...p,
        dancerId,
        dancerName: d ? `${d.firstName} ${d.lastName}`.trim() : null,
        matchedBy,
        note,
        candidates: dancerId ? [] : m.candidates,
        pagePath: `licence-imports/${importId}/page-${p.page}.pdf`,
      });
    }

    // Une page = un PDF : copie d'archive (rattachement manuel ultérieur) +
    // publication pour les danseurs rattachés. Par lots pour ne pas saturer.
    const structures = [...new Set(results.map(r => r.structure).filter(Boolean))] as string[];
    await importRef.set({
      status: 'processing',
      seasonId: season.id,
      seasonLabel: season.label,
      fileName: fileName ?? 'licences.pdf',
      structures,
      validUntil: results[0]?.validUntil ?? null,
      pageCount: results.length,
      matchedCount: results.filter(r => r.dancerId).length,
      pages: results,
      createdBy: request.auth!.uid,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    try {
      const BATCH = 8;
      for (let i = 0; i < results.length; i += BATCH) {
        await Promise.all(results.slice(i, i + BATCH).map(async (r) => {
          const single = await PDFDocument.create();
          const [copied] = await single.copyPages(source, [r.page - 1]);
          single.addPage(copied);
          const pageBytes = await single.save();
          // Lien à jeton (comme les reçus) : l'admin ouvre la page sans
          // dépendre des règles Storage, qui ne voient que le rôle du compte.
          r.pageUrl = await uploadPdf(r.pagePath, pageBytes);
          if (r.dancerId) await publishLicence(r, dancerById.get(r.dancerId)!, pageBytes, season, importId);
        }));
      }
    } catch (e) {
      console.error('[importFfdanseLicences] échec publication', e);
      await importRef.update({ status: 'error' });
      throw new HttpsError('internal', 'Erreur pendant la publication des licences.');
    }

    await importRef.update({ status: 'done', pages: results });
    await replaceOlderImports(importId, season.id, structures);
    console.log(`[importFfdanseLicences] ${importId} — ${results.length} pages, ${results.filter(r => r.dancerId).length} rattachées`);
    return { importId, pageCount: results.length, matchedCount: results.filter(r => r.dancerId).length };
  },
);

// ── assignFfdanseLicence — rattachement manuel d'une page (ou retrait) ────────
export const assignFfdanseLicence = onCall(
  { region: REGION, memory: '512MiB' },
  async (request) => {
    await assertLicencesPageAccess(request.auth?.uid);
    const { importId, page, dancerId } = (request.data ?? {}) as {
      importId?: string; page?: number; dancerId?: string | null;
    };
    if (!importId || typeof page !== 'number') throw new HttpsError('invalid-argument', 'Paramètres manquants.');

    const db = getDb();
    const importRef = db.doc(`licenceImports/${importId}`);
    const importSnap = await importRef.get();
    if (!importSnap.exists) throw new HttpsError('not-found', 'Import introuvable.');
    const data = importSnap.data()!;
    const pages = data.pages as ImportPageResult[];
    const idx = pages.findIndex(p => p.page === page);
    if (idx < 0) throw new HttpsError('not-found', 'Page introuvable.');
    const season = { id: data.seasonId as string, label: data.seasonLabel as string };
    const current = pages[idx];

    if (dancerId) {
      const other = pages.find(p => p.dancerId === dancerId && p.page !== page);
      if (other) throw new HttpsError('failed-precondition', `Ce danseur est déjà rattaché à la page ${other.page}.`);
    }

    if (current.dancerId && current.dancerId !== dancerId) {
      await unpublishLicence(season.id, current.dancerId, importId);
    }

    let updated: ImportPageResult;
    if (dancerId) {
      const dSnap = await db.doc(`dancers/${dancerId}`).get();
      if (!dSnap.exists || dSnap.data()!.isDeleted === true) throw new HttpsError('not-found', 'Danseur introuvable.');
      const d = dSnap.data()!;
      const dancer = { id: dSnap.id, accountId: d.accountId as string, firstName: d.firstName ?? '', lastName: d.lastName ?? '' };
      const pageBytes = await downloadBytes(current.pagePath);
      await publishLicence(current, dancer, pageBytes, season, importId);
      updated = { ...current, dancerId, dancerName: `${dancer.firstName} ${dancer.lastName}`.trim(), matchedBy: 'manuel', note: null };
    } else {
      updated = { ...current, dancerId: null, dancerName: null, matchedBy: null, note: 'Rattachement retiré' };
    }

    const newPages = [...pages];
    newPages[idx] = updated;
    await importRef.update({ pages: newPages, matchedCount: newPages.filter(p => p.dancerId).length });
    return { ok: true };
  },
);
