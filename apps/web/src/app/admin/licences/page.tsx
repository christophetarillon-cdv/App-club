'use client';

// Import des licences FFDanse : l'admin dépose le PDF de l'extranet FFDanse
// (une page par licencié, un fichier par structure affiliée). La Cloud
// Function importFfdanseLicences découpe le PDF, rattache chaque page à un
// danseur et publie la licence dans « Mes documents ». Cette page affiche le
// rapport de rattachement et permet de corriger à la main.

import { useEffect, useMemo, useState } from 'react';
import { collection, getDocs, query, where, doc, getDoc } from 'firebase/firestore';
import { ref as storageRef, getDownloadURL } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { db, storage, functions } from '@/lib/firebase';

interface Season { id: string; label: string; isActive: boolean; startSeconds: number }
interface Candidate { id: string; name: string; birthDate: string | null }
interface ImportPage {
  page: number;
  lastName: string;
  firstName: string;
  birthDate: string | null;
  licenceNumber: string | null;
  structure: string | null;
  role: string | null;
  dancerId: string | null;
  dancerName: string | null;
  matchedBy: 'numero' | 'nom+naissance' | 'nom' | 'manuel' | null;
  note: string | null;
  candidates: Candidate[];
  pagePath: string;
  pageUrl?: string;
}
interface LicenceImport {
  id: string;
  status: 'processing' | 'done' | 'error';
  seasonId: string;
  seasonLabel: string;
  fileName: string;
  structures: string[];
  validUntil: string | null;
  pageCount: number;
  matchedCount: number;
  pages: ImportPage[];
  createdAt?: { seconds: number };
}
interface DancerOption { id: string; name: string; birthDate: string | null }

const MATCH_LABELS: Record<NonNullable<ImportPage['matchedBy']>, string> = {
  numero: 'N° FFDanse',
  'nom+naissance': 'Nom + naissance',
  nom: 'Nom seul',
  manuel: 'Manuel',
};

const INPUT = 'border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function formatTs(ts?: { seconds: number }) {
  if (!ts) return '';
  return new Date(ts.seconds * 1000).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Erreur inattendue.';
}

export default function AdminLicencesPage() {
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [seasonId, setSeasonId] = useState('');
  const [imports, setImports] = useState<LicenceImport[]>([]);
  const [dancers, setDancers] = useState<DancerOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busyPage, setBusyPage] = useState<string | null>(null);
  const [pickers, setPickers] = useState<Record<string, string>>({});

  useEffect(() => {
    Promise.all([getDocs(collection(db, 'seasons')), getDocs(collection(db, 'dancers'))]).then(([seasonSnap, dancerSnap]) => {
      const list = seasonSnap.docs
        .map(d => ({
          id: d.id,
          label: (d.data().label as string) ?? d.id,
          isActive: d.data().isActive === true,
          startSeconds: d.data().startDate?.seconds ?? 0,
        }))
        .sort((a, b) => b.startSeconds - a.startSeconds);
      setSeasons(list);
      setSeasonId((list.find(s => s.isActive) ?? list[0])?.id ?? '');
      setDancers(
        dancerSnap.docs
          .filter(d => d.data().isDeleted !== true)
          .map(d => {
            const data = d.data();
            const bd = data.birthDate?.seconds
              ? new Date(data.birthDate.seconds * 1000).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' })
              : null;
            return { id: d.id, name: `${data.lastName ?? ''} ${data.firstName ?? ''}`.trim(), birthDate: bd };
          })
          .sort((a, b) => a.name.localeCompare(b.name, 'fr')),
      );
    }).catch(e => setError(errorMessage(e)));
  }, []);

  const loadImports = async (sid: string) => {
    if (!sid) return;
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, 'licenceImports'), where('seasonId', '==', sid)));
      setImports(
        snap.docs
          .map(d => ({ id: d.id, ...d.data() } as LicenceImport))
          .sort((a, b) => (b.createdAt?.seconds ?? 0) - (a.createdAt?.seconds ?? 0)),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadImports(seasonId); }, [seasonId]);

  const reloadImport = async (importId: string) => {
    const snap = await getDoc(doc(db, 'licenceImports', importId));
    if (!snap.exists()) return;
    const updated = { id: snap.id, ...snap.data() } as LicenceImport;
    setImports(prev => prev.map(i => (i.id === importId ? updated : i)));
  };

  const handleImport = async () => {
    if (!file || !seasonId) return;
    setError(null); setInfo(null); setImporting(true);
    try {
      const pdfBase64 = await fileToBase64(file);
      const call = httpsCallable<unknown, { importId: string; pageCount: number; matchedCount: number }>(
        functions, 'importFfdanseLicences', { timeout: 540_000 },
      );
      const res = await call({ seasonId, fileName: file.name, pdfBase64 });
      const { importId, pageCount, matchedCount } = res.data;
      setInfo(`${matchedCount} licence${matchedCount > 1 ? 's' : ''} sur ${pageCount} rattachée${matchedCount > 1 ? 's' : ''} et publiée${matchedCount > 1 ? 's' : ''} dans « Mes documents ».`);
      setFile(null);
      await loadImports(seasonId);
      setExpanded(importId);
      setShowAll(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setImporting(false);
    }
  };

  const assign = async (imp: LicenceImport, page: number, dancerId: string | null) => {
    const key = `${imp.id}:${page}`;
    setError(null); setBusyPage(key);
    try {
      await httpsCallable(functions, 'assignFfdanseLicence')({ importId: imp.id, page, dancerId });
      await reloadImport(imp.id);
      setPickers(p => ({ ...p, [key]: '' }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusyPage(null);
    }
  };

  const openPage = async (p: ImportPage) => {
    if (p.pageUrl) { window.open(p.pageUrl, '_blank'); return; }
    try {
      window.open(await getDownloadURL(storageRef(storage, p.pagePath)), '_blank');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const dancerByName = useMemo(() => new Map(dancers.map(d => [`${d.name}${d.birthDate ? ` (${d.birthDate})` : ''}`, d.id])), [dancers]);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-bold text-gray-900">Licences FFDanse</h1>
        <p className="text-sm text-gray-500 mt-1">
          Déposez le PDF des licences téléchargé sur l&apos;extranet FFDanse (un fichier par structure).
          Chaque licence est rattachée à son danseur et publiée dans son espace « Mes documents ».
        </p>
      </div>

      <div className="bg-white rounded-2xl border border-gray-200 p-6 mb-6 space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Saison</label>
            <select value={seasonId} onChange={e => setSeasonId(e.target.value)} className={INPUT}>
              {seasons.map(s => <option key={s.id} value={s.id}>{s.label}{s.isActive ? ' (en cours)' : ''}</option>)}
            </select>
          </div>
          <div className="flex-1 min-w-[220px]">
            <label className="block text-xs font-medium text-gray-600 mb-1">PDF des licences</label>
            <input type="file" accept="application/pdf" onChange={e => setFile(e.target.files?.[0] ?? null)}
              className="w-full text-sm text-gray-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100" />
          </div>
          <button onClick={handleImport} disabled={!file || !seasonId || importing}
            className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50">
            {importing ? 'Import en cours…' : 'Importer'}
          </button>
        </div>
        {importing && (
          <p className="text-xs text-gray-500">Découpage du PDF et rattachement des danseurs — compter environ une minute pour 150 licences.</p>
        )}
        <p className="text-xs text-gray-400">
          Réimporter le fichier d&apos;une structure remplace son import précédent (rapport et licences publiées), sans toucher à l&apos;autre structure.
        </p>
      </div>

      {error && <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
      {info && <div className="mb-4 rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700">{info}</div>}

      {loading ? (
        <p className="text-sm text-gray-400">Chargement…</p>
      ) : imports.length === 0 ? (
        <p className="text-sm text-gray-400">Aucun import pour cette saison.</p>
      ) : (
        <div className="space-y-4">
          {imports.map(imp => {
            const open = expanded === imp.id;
            const toCheck = imp.pages.filter(p => !p.dancerId);
            const visible = showAll ? imp.pages : toCheck;
            return (
              <div key={imp.id} className="bg-white rounded-2xl border border-gray-200">
                <button onClick={() => setExpanded(open ? null : imp.id)} className="w-full text-left px-6 py-4 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-semibold text-gray-900">{imp.structures.join(', ') || imp.fileName}</span>
                  <span className="text-xs text-gray-400">{imp.fileName} · {formatTs(imp.createdAt)}</span>
                  {imp.status === 'processing' && <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">En cours</span>}
                  {imp.status === 'error' && <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-red-100 text-red-700">Erreur</span>}
                  <span className="ml-auto text-sm">
                    <span className="font-medium text-gray-900">{imp.matchedCount}</span>
                    <span className="text-gray-500"> / {imp.pageCount} rattachées</span>
                    {toCheck.length > 0 && (
                      <span className="ml-3 text-xs font-medium px-2 py-0.5 rounded-full bg-orange-100 text-orange-700">{toCheck.length} à vérifier</span>
                    )}
                  </span>
                </button>

                {open && (
                  <div className="border-t border-gray-100 px-6 py-4">
                    <div className="flex items-center gap-4 mb-3 text-sm">
                      <button onClick={() => setShowAll(false)} className={!showAll ? 'font-semibold text-blue-700' : 'text-gray-500'}>À vérifier ({toCheck.length})</button>
                      <button onClick={() => setShowAll(true)} className={showAll ? 'font-semibold text-blue-700' : 'text-gray-500'}>Toutes ({imp.pages.length})</button>
                      {imp.validUntil && <span className="ml-auto text-xs text-gray-400">Valables jusqu&apos;au {imp.validUntil}</span>}
                    </div>

                    {visible.length === 0 ? (
                      <p className="text-sm text-gray-500 py-2">Toutes les licences sont rattachées.</p>
                    ) : (
                      <div className="divide-y divide-gray-100">
                        {visible.map(p => {
                          const key = `${imp.id}:${p.page}`;
                          const busy = busyPage === key;
                          const picked = pickers[key] ?? '';
                          return (
                            <div key={p.page} className="py-3 flex flex-col md:flex-row md:items-start gap-2 md:gap-4">
                              <div className="md:w-64 shrink-0">
                                <p className="text-sm font-medium text-gray-900">{p.lastName} {p.firstName}</p>
                                <p className="text-xs text-gray-500">
                                  {p.birthDate ?? '—'} · {p.licenceNumber ?? 'sans n°'}
                                </p>
                                <button onClick={() => openPage(p)} className="text-xs text-blue-600 hover:underline">
                                  Voir la page {p.page}
                                </button>
                              </div>

                              <div className="flex-1 min-w-0">
                                {p.dancerId ? (
                                  <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <span className="text-green-700">→ {p.dancerName}</span>
                                    {p.matchedBy && (
                                      <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{MATCH_LABELS[p.matchedBy]}</span>
                                    )}
                                    {p.note && <span className="text-xs text-amber-700">{p.note}</span>}
                                    <button disabled={busy} onClick={() => assign(imp, p.page, null)}
                                      className="text-xs text-red-600 hover:underline disabled:opacity-50">Retirer</button>
                                  </div>
                                ) : (
                                  <div className="space-y-2">
                                    {p.note && <p className="text-xs text-orange-700">{p.note}</p>}
                                    {p.candidates.length > 0 && (
                                      <div className="flex flex-wrap gap-2">
                                        {p.candidates.map(c => (
                                          <button key={c.id} disabled={busy} onClick={() => assign(imp, p.page, c.id)}
                                            className="text-xs px-2.5 py-1 rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                                            Rattacher à {c.name}{c.birthDate ? ` (${c.birthDate})` : ''}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                    <div className="flex flex-wrap items-center gap-2">
                                      <input list="licence-dancers" value={picked} placeholder="Chercher un danseur…"
                                        onChange={e => setPickers(prev => ({ ...prev, [key]: e.target.value }))}
                                        className={`${INPUT} w-72 py-1.5`} />
                                      <button disabled={busy || !dancerByName.get(picked)} onClick={() => assign(imp, p.page, dancerByName.get(picked)!)}
                                        className="text-xs px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
                                        {busy ? '…' : 'Rattacher'}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <datalist id="licence-dancers">
        {[...dancerByName.keys()].map(label => <option key={label} value={label} />)}
      </datalist>
    </div>
  );
}
