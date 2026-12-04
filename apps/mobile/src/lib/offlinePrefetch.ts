import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Dancer } from '@cdv/types';
import { checkOnline } from '@/lib/offline';
import { fetchDancerDocuments } from '@/lib/dancerDocuments';
import { ensureOfflinePdf, ensurePdfEngine } from '@/lib/pdfOffline';

// Prépare le hors ligne en arrière-plan, quand il y a du réseau : liste des
// documents de chaque danseur du compte + PDF de ses licences + moteur PDF.
// Ainsi la licence est consultable sans réseau même si elle n'a jamais été
// ouverte. Au plus toutes les 6 h (quelques lectures Firestore et ~100 Ko par
// licence, téléchargée une seule fois).

const EVERY_MS = 6 * 60 * 60 * 1000;

export function useOfflinePrefetch(uid: string | null, dancers: Dancer[]) {
  const dancerIds = dancers.map(d => d.id).join(',');

  useEffect(() => {
    if (!uid || !dancerIds) return;
    let cancelled = false;
    const stampKey = `cdcv_offline_prefetch_at_${uid}`;

    (async () => {
      try {
        const last = Number(await AsyncStorage.getItem(stampKey)) || 0;
        if (Date.now() - last < EVERY_MS) return;
        if (!(await checkOnline()) || cancelled) return;

        await ensurePdfEngine().catch(() => {});
        for (const dancerId of dancerIds.split(',')) {
          if (cancelled) return;
          const { docs } = await fetchDancerDocuments(uid, dancerId);
          for (const d of docs) {
            if (d.type === 'licence' && d.fileUrl) await ensureOfflinePdf(d.fileUrl).catch(() => {});
          }
        }
        await AsyncStorage.setItem(stampKey, String(Date.now()));
      } catch (e) {
        console.warn('[offlinePrefetch]', e);
      }
    })();

    return () => { cancelled = true; };
  }, [uid, dancerIds]);
}
