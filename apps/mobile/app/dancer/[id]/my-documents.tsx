import { useEffect, useState, useMemo } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, FlatList,
  ActivityIndicator, ScrollView,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { Colors } from '@/constants/Colors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Rect, Circle } from 'react-native-svg';
import type { PersonalDocument } from '@cdv/types';
import { setPdfViewerRequest } from '@/lib/pdfViewerStore';
import { fetchDancerDocuments, loadDancerDocumentsOffline, type DocSeason as Season } from '@/lib/dancerDocuments';
import { reportNetworkFailure } from '@/lib/offline';

const TYPE_CONFIG = {
  receipt:      { label: 'Reçu de paiement',      color: '#3B6D11', bg: '#EAF3DE' },
  attestation:  { label: 'Attestation',            color: '#185FA5', bg: '#E8F4FD' },
  invoice:      { label: 'Facture',                color: '#534AB7', bg: '#EEEDFE' },
  cancellation: { label: 'Certificat d\'annulation', color: '#991B1B', bg: '#FEE2E2' },
  licence:      { label: 'Licence FFDanse',        color: '#92400E', bg: '#FEF3C7' },
} as const;

function formatAmount(cents: number) {
  return (cents / 100).toFixed(2).replace('.', ',') + ' €';
}

function formatDate(ts: { seconds: number }) {
  return new Date(ts.seconds * 1000).toLocaleDateString('fr-FR', {
    day: 'numeric', month: 'long', year: 'numeric',
  });
}

function EmptyState() {
  return (
    <View style={styles.empty}>
      <Svg width={56} height={56} viewBox="0 0 24 24" fill="none">
        <Rect x={3} y={2} width={14} height={18} rx={2} stroke={Colors.border} strokeWidth={1.5} />
        <Path d="M7 7h6M7 10h4" stroke={Colors.border} strokeWidth={1.5} strokeLinecap="round" />
        <Circle cx={17} cy={17} r={5} fill={Colors.background} stroke={Colors.border} strokeWidth={1.5} />
        <Path d="M17 15v4M15 17h4" stroke={Colors.border} strokeWidth={1.5} strokeLinecap="round" />
      </Svg>
      <Text style={styles.emptyTitle}>Aucun document disponible</Text>
      <Text style={styles.emptySub}>
        Les reçus de paiement, attestations et licence FFDanse apparaîtront ici automatiquement.
      </Text>
    </View>
  );
}

function DocCard({ doc }: { doc: PersonalDocument }) {
  const config = TYPE_CONFIG[doc.type] ?? TYPE_CONFIG.receipt;
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <View style={[styles.badge, { backgroundColor: config.bg }]}>
          <Text style={[styles.badgeText, { color: config.color }]}>{config.label}</Text>
        </View>
        {doc.receiptNumber && (
          <Text style={styles.receiptNum}>#{doc.receiptNumber}</Text>
        )}
      </View>

      <View style={styles.cardBody}>
        {doc.memberName && (
          <Text style={styles.memberName}>{doc.memberName}</Text>
        )}
        <View style={styles.metaRow}>
          {doc.seasonLabel && (
            <Text style={styles.meta}>{doc.seasonLabel}</Text>
          )}
          {doc.amount !== undefined && (
            <Text style={styles.amount}>{formatAmount(doc.amount)}</Text>
          )}
        </View>
        {doc.type === 'licence' && (
          <Text style={styles.meta}>
            {[doc.licenceStructure, doc.licenceNumber && `N° ${doc.licenceNumber}`, doc.licenceValidUntil && `valable jusqu'au ${doc.licenceValidUntil}`].filter(Boolean).join(' · ')}
          </Text>
        )}
        <Text style={styles.date}>{formatDate(doc.generatedAt)}</Text>
      </View>

      <TouchableOpacity
        style={styles.downloadBtn}
        onPress={() => {
          setPdfViewerRequest({ url: doc.fileUrl, title: config.label, fileName: doc.fileName ?? `${doc.type}.pdf` });
          router.push({ pathname: '/dancer/[id]/pdf-viewer', params: { id } });
        }}
        activeOpacity={0.75}
      >
        <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
          <Path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M7 10l5 5 5-5M12 15V3" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
        <Text style={styles.downloadText}>Ouvrir le PDF</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function MyDocumentsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();

  const [allDocs, setAllDocs]             = useState<PersonalDocument[]>([]);
  const [validatedSeasons, setValidatedSeasons] = useState<Season[]>([]);
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>('');
  const [loading, setLoading]             = useState(true);

  // Sans réseau : dernière liste gardée sur le téléphone (la licence reste
  // consultable). `offlineEmpty` = rien de gardé pour ce danseur.
  const [offlineEmpty, setOfflineEmpty] = useState(false);

  useEffect(() => {
    if (!user || !id) return;
    let cancelled = false;
    const apply = ({ docs, validatedSeasons: validated }: { docs: PersonalDocument[]; validatedSeasons: Season[] }) => {
      if (cancelled) return;
      setAllDocs(docs);
      setValidatedSeasons(validated);
      const defaultSeason = validated.find(s => s.isActive) ?? validated[0];
      if (defaultSeason) setSelectedSeasonId(defaultSeason.id);
    };
    fetchDancerDocuments(user.uid, id)
      .then(apply)
      .catch(async () => {
        reportNetworkFailure();
        const cached = await loadDancerDocumentsOffline(user.uid, id);
        if (cached) apply(cached);
        else if (!cancelled) setOfflineEmpty(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user, id]);

  const selectedSeason = validatedSeasons.find(s => s.id === selectedSeasonId);

  // Sélecteur visible uniquement si le danseur a au moins une saison précédente validée
  const showSeasonSelector = validatedSeasons.length > 1;

  const visibleDocs = useMemo(() => {
    if (!showSeasonSelector || !selectedSeason) return allDocs;
    return allDocs.filter(d => {
      if (!d.seasonLabel) return true; // documents sans saison → toujours visibles
      return d.seasonLabel === selectedSeason.label;
    });
  }, [allDocs, showSeasonSelector, selectedSeason]);

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
        <LinearGradient
          colors={['#2F86C0', '#2F86C0', '#7FBFE3', '#D8EAF3', Colors.background]}
          locations={[0, 0.32, 0.58, 0.8, 0.97]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <View style={styles.headerWave} pointerEvents="none">
          <Svg width="100%" height="100%" viewBox="0 0 400 44" preserveAspectRatio="none">
            <Path d="M0 22 Q100 2 200 18 Q300 32 400 12 L400 44 L0 44 Z" fill={Colors.background} />
          </Svg>
        </View>
        <TouchableOpacity style={styles.headerRow} onPress={() => router.back()} activeOpacity={0.7}>
          <Text style={styles.backChevron}>‹</Text>
          <Text style={styles.headerTitle}>Mes documents</Text>
        </TouchableOpacity>
      </View>

      {showSeasonSelector && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.seasonRow}
        >
          {validatedSeasons.map(s => {
            const active = s.id === selectedSeasonId;
            return (
              <TouchableOpacity
                key={s.id}
                style={[styles.seasonChip, active && styles.seasonChipActive]}
                onPress={() => setSelectedSeasonId(s.id)}
                activeOpacity={0.75}
              >
                {s.isActive && (
                  <View style={[styles.seasonDot, active && styles.seasonDotActive]} />
                )}
                <Text style={[styles.seasonChipText, active && styles.seasonChipTextActive]}>
                  {s.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {loading ? (
        <View style={styles.loader}>
          <ActivityIndicator color={Colors.primary} size="large" />
        </View>
      ) : (
        <FlatList
          data={visibleDocs}
          keyExtractor={d => d.id}
          contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 32 }]}
          ListEmptyComponent={offlineEmpty ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>Pas de réseau</Text>
              <Text style={styles.emptySub}>Tes documents n'ont pas encore été enregistrés sur ce téléphone. Ils s'afficheront dès que tu auras du réseau.</Text>
            </View>
          ) : <EmptyState />}
          renderItem={({ item }) => <DocCard doc={item} />}
          showsVerticalScrollIndicator={false}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },

  header: { paddingHorizontal: 20, paddingBottom: 56, overflow: 'hidden' },
  headerWave: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 44 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  backChevron: { color: '#fff', fontSize: 26, marginTop: -2 },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '600' },

  seasonRow: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    alignItems: 'center',
  },
  seasonChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  seasonChipActive: {
    backgroundColor: '#185FA5',
    borderColor: '#185FA5',
  },
  seasonChipText: { fontSize: 13, fontWeight: '500', color: Colors.textSecondary },
  seasonChipTextActive: { color: '#fff', fontWeight: '600' },
  seasonDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#22C55E',
  },
  seasonDotActive: { backgroundColor: 'rgba(255,255,255,0.8)' },

  loader: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  list: { paddingHorizontal: 20, paddingTop: 16, gap: 12 },

  card: {
    backgroundColor: Colors.white,
    borderRadius: 16,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
    borderWidth: 0.5,
    borderColor: 'rgba(0,0,0,0.06)',
    gap: 12,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  badgeText: { fontSize: 12, fontWeight: '600' },
  receiptNum: { fontSize: 13, color: Colors.textSecondary, fontWeight: '500' },

  cardBody: { gap: 4 },
  memberName: { fontSize: 15, fontWeight: '600', color: Colors.text },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  meta: { fontSize: 13, color: Colors.textSecondary },
  amount: { fontSize: 15, fontWeight: '700', color: Colors.text },
  date: { fontSize: 12, color: Colors.textLight, marginTop: 2 },

  downloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    borderRadius: 10,
    paddingVertical: 10,
  },
  downloadText: { color: '#fff', fontSize: 14, fontWeight: '600' },

  empty: { alignItems: 'center', paddingTop: 60, paddingHorizontal: 32, gap: 12 },
  emptyTitle: { fontSize: 16, fontWeight: '600', color: Colors.text, textAlign: 'center' },
  emptySub: { fontSize: 13, color: Colors.textSecondary, textAlign: 'center', lineHeight: 20 },
});
