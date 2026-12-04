import { collection, query, where, orderBy, getDocs } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { saveOffline, loadOffline, assertFromServer } from '@/lib/offline';
import type { PersonalDocument } from '@cdv/types';

export interface DocSeason { id: string; label: string; startDateSeconds: number; isActive: boolean; }
export interface DancerDocuments { docs: PersonalDocument[]; validatedSeasons: DocSeason[]; }

const cacheKey = (uid: string, dancerId: string) => `docs_${uid}_${dancerId}`;

/** Documents (reçus, attestations, licence) d'UN danseur, lus en ligne. */
export async function fetchDancerDocuments(uid: string, dancerId: string): Promise<DancerDocuments> {
  const [docsSnapA, docsSnapB, membershipSnapA, membershipSnapB, seasonSnap] = await Promise.all([
    getDocs(query(collection(db, 'documents'), where('userId', '==', uid), orderBy('generatedAt', 'desc'))),
    // Cotisation payée par un autre compte ("Moi + danseurs d'un autre
    // compte") — sans ça, le reçu/attestation reste invisible pour ce danseur.
    getDocs(query(collection(db, 'documents'), where('visibleUserIds', 'array-contains', uid), orderBy('generatedAt', 'desc'))),
    getDocs(query(collection(db, 'memberships'), where('userId', '==', uid))),
    // Cotisation payée par un autre compte — sans ça, les saisons validées
    // restent bloquées à tort.
    getDocs(query(collection(db, 'memberships'), where('visibleUserIds', 'array-contains', uid))),
    getDocs(collection(db, 'seasons')),
  ]);
  assertFromServer(docsSnapA, docsSnapB, membershipSnapA, membershipSnapB, seasonSnap);

  const mergedDocs = [...new Map([...docsSnapA.docs, ...docsSnapB.docs].map(d => [d.id, d])).values()]
    .sort((a, b) => (b.data().generatedAt?.seconds ?? 0) - (a.data().generatedAt?.seconds ?? 0));
  // Ne garder que les documents de CE danseur — éviter d'exposer les
  // documents d'un autre danseur du même compte (ex : fratrie).
  const docs = mergedDocs
    .map(d => ({ id: d.id, ...d.data() } as PersonalDocument))
    .filter(d => d.dancerId === dancerId);

  const membershipDocs = [...new Map([...membershipSnapA.docs, ...membershipSnapB.docs].map(d => [d.id, d])).values()];
  const paidIds = new Set(
    membershipDocs
      .filter(d => d.data().dancerId === dancerId)
      .filter(d => d.data().paymentPlanStatus === 'approved' || d.data().status === 'active')
      .map(d => d.data().seasonId as string).filter(Boolean),
  );

  const validatedSeasons: DocSeason[] = seasonSnap.docs
    .filter(d => paidIds.has(d.id))
    .map(d => ({
      id: d.id,
      label: d.data().label ?? d.id,
      startDateSeconds: d.data().startDate?.seconds ?? 0,
      isActive: d.data().isActive === true,
    }))
    .sort((a, b) => b.startDateSeconds - a.startDateSeconds); // plus récente en premier

  const result = { docs, validatedSeasons };
  void saveOffline(cacheKey(uid, dancerId), result);
  return result;
}

/** Dernière version gardée sur le téléphone (null si jamais chargée). */
export function loadDancerDocumentsOffline(uid: string, dancerId: string): Promise<DancerDocuments | null> {
  return loadOffline<DancerDocuments>(cacheKey(uid, dancerId));
}
