import { useEffect, useState, useRef, useCallback } from 'react';
import { signOutAndReleasePush } from '@/lib/pushNotifications';
import {
  View, Text, Image, ScrollView, TouchableOpacity,
  StyleSheet, TextInput, KeyboardAvoidingView, Platform,
  Alert, Keyboard, ActivityIndicator,
} from 'react-native';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import {
  collection, query, orderBy, limit, getDocs, where,
  addDoc, deleteDoc, doc, serverTimestamp,
} from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';
import { useDancer } from '@/contexts/DancerContext';
import { usePagePermissions } from '@/contexts/PagePermissionsContext';
import { Colors } from '@/constants/Colors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import Svg, { Path, Ellipse } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import BottomTabBar from '@/components/BottomTabBar';
import type { Announcement } from '@cdv/types';

// ── Icônes SVG inline ──────────────────────────────────────────────────────

function VideoIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M3 6.5C3 5.12 4.12 4 5.5 4h9C15.88 4 17 5.12 17 6.5v11C17 18.88 15.88 20 14.5 20h-9A2.5 2.5 0 013 17.5v-11z" stroke="white" strokeWidth={1.5}/>
      <Path d="M17 9l4-2v10l-4-2V9z" stroke="white" strokeWidth={1.5} strokeLinejoin="round"/>
    </Svg>
  );
}

function AudioIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M9 18V5l12-2v13" stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"/>
      <Path d="M6 21a3 3 0 100-6 3 3 0 000 6z" stroke="white" strokeWidth={1.5}/>
      <Path d="M18 19a3 3 0 100-6 3 3 0 000 6z" stroke="white" strokeWidth={1.5}/>
    </Svg>
  );
}

function CalendarIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 9v7.5"
        stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"/>
    </Svg>
  );
}

function UsersIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"
        stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"/>
    </Svg>
  );
}

function SwitchIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 3M21 7.5H7.5"
        stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"/>
    </Svg>
  );
}

function DocIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M9 12h6M9 16h6M9 8h3M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z" stroke="white" strokeWidth={1.5} strokeLinecap="round"/>
    </Svg>
  );
}

function KioskIcon() {
  return (
    <Svg width={44} height={44} viewBox="0 0 24 24" fill="none">
      <Path d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 013.75 9.375v-4.5zM13.5 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0 0113.5 9.375v-4.5zM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5a1.125 1.125 0 01-1.125-1.125v-4.5z" stroke="white" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"/>
      <Path d="M13.5 13.5h1.5v1.5h-1.5zM19.5 13.5H21v1.5h-1.5zM13.5 19.5h1.5V21h-1.5zM19.5 19.5H21V21h-1.5zM16.5 16.5H18V18h-1.5z" fill="white"/>
    </Svg>
  );
}

// ── Vague décorative des cartes ────────────────────────────────────────────

function CardWaves() {
  return (
    <Svg style={StyleSheet.absoluteFill} viewBox="0 0 340 90" preserveAspectRatio="none">
      <Ellipse cx={260} cy={90} rx={130} ry={80} fill="rgba(255,255,255,0.08)" />
      <Ellipse cx={300} cy={20} rx={100} ry={70} fill="rgba(255,255,255,0.06)" />
      <Path d="M0 55 Q80 30 160 55 Q240 80 340 50 L340 90 L0 90 Z" fill="rgba(255,255,255,0.07)" />
    </Svg>
  );
}

// ── Composant principal ────────────────────────────────────────────────────

export default function DancerHomeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user, dancers, markMessagesAsRead } = useAuth();
  const { selectedDancer, clearDancer } = useDancer();
  const { hasPerm } = usePagePermissions();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  const [cotisationSeasonLabel, setCotisationSeasonLabel] = useState<string | null>(null);

  const isAdmin = selectedDancer?.roles?.includes('admin') ?? false;


  const loadAnnouncements = () => {
    getDocs(
      query(collection(db, 'announcements'), orderBy('sentAt', 'desc'), limit(5))
    ).then(snap => {
      setAnnouncements(snap.docs.map(d => ({ id: d.id, ...d.data() } as Announcement)));
    }).catch(() => {});
  };

  // Bandeau "Cotisation en attente" : affiché tant qu'aucune cotisation
  // (même non validée) n'existe pour la saison active — dès qu'un plan est
  // créé, qu'il soit approuvé ou non, le bandeau disparaît. Pas de date de
  // fin, pas de fermeture manuelle (décision Christophe).
  const loadCotisationStatus = useCallback(async () => {
    if (!user || !selectedDancer) { setCotisationSeasonLabel(null); return; }
    try {
      const seasonsSnap = await getDocs(query(collection(db, 'seasons'), where('isActive', '==', true)));
      if (seasonsSnap.empty) { setCotisationSeasonLabel(null); return; }
      const activeSeason = seasonsSnap.docs[0]!;
      // Deux requêtes : `userId` (payeur) et `visibleUserIds` (danseur d'un
      // autre compte inclus dans une cotisation payée par quelqu'un
      // d'autre) — sinon le bandeau reste affiché à tort pour ce danseur.
      const [byUserId, byVisible] = await Promise.all([
        getDocs(query(
          collection(db, 'memberships'),
          where('userId', '==', user.uid),
          where('seasonId', '==', activeSeason.id),
          where('dancerId', '==', selectedDancer.id),
        )),
        getDocs(query(
          collection(db, 'memberships'),
          where('visibleUserIds', 'array-contains', user.uid),
          where('seasonId', '==', activeSeason.id),
          where('dancerId', '==', selectedDancer.id),
        )),
      ]);
      const hasMembership = !byUserId.empty || !byVisible.empty;
      setCotisationSeasonLabel(hasMembership ? null : (activeSeason.data().label as string));
    } catch (err) {
      console.error('cotisation status:', err);
      setCotisationSeasonLabel(null);
    }
  }, [user, selectedDancer]);

  useFocusEffect(useCallback(() => { loadAnnouncements(); }, []));
  useFocusEffect(useCallback(() => { loadCotisationStatus(); }, [loadCotisationStatus]));

  const nav = (screen: string) => router.push(`/dancer/${id}/${screen}` as any);

  const handleChangeDancer = () => {
    clearDancer();
    router.replace('/select-dancer');
  };

  const handleSignOut = () => {
    Alert.alert('Se déconnecter', 'Confirmer la déconnexion ?', [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Se déconnecter', style: 'destructive', onPress: () => signOutAndReleasePush() },
    ]);
  };

  const openSheet = () => {
    setTitle('');
    setBody('');
    setSheetOpen(true);
  };

  const closeSheet = () => {
    Keyboard.dismiss();
    setSheetOpen(false);
  };

  const handlePublish = async () => {
    if (!title.trim() || !body.trim() || saving) return;
    setSaving(true);
    try {
      await addDoc(collection(db, 'announcements'), {
        title: title.trim(),
        body: body.trim(),
        sentAt: serverTimestamp(),
        sentBy: selectedDancer?.id ?? '',
        channelId: '',
        recipientCount: 0,
      });
      closeSheet();
      loadAnnouncements();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (a: Announcement) => {
    Alert.alert(
      'Supprimer cette actualité ?',
      `"${a.title}"`,
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Supprimer', style: 'destructive',
          onPress: async () => {
            await deleteDoc(doc(db, 'announcements', a.id));
            loadAnnouncements();
          },
        },
      ]
    );
  };

  if (!selectedDancer) return null;

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: 100 + insets.bottom }}
        showsVerticalScrollIndicator={false}
        bounces={false}
      >
        {/* ── Header bleu ── */}
        <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
          <LinearGradient
            colors={['#2F86C0', '#7FBFE3', '#D8EAF3', Colors.background]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.headerWave} pointerEvents="none">
            <Svg width="100%" height="100%" viewBox="0 0 400 44" preserveAspectRatio="none">
              <Path d="M0 22 Q100 2 200 18 Q300 32 400 12 L400 44 L0 44 Z" fill={Colors.background} />
            </Svg>
          </View>

          <View style={styles.headerTop}>
            <TouchableOpacity style={styles.photoWrapper} onPress={() => nav('infos')} activeOpacity={0.85}>
              {selectedDancer.photoUrl ? (
                <Image source={{ uri: selectedDancer.photoUrl }} style={styles.photo} />
              ) : (
                <View style={[styles.photo, styles.photoFallback]}>
                  <Text style={styles.photoInitials}>
                    {`${selectedDancer.firstName[0] ?? ''}${selectedDancer.lastName[0] ?? ''}`.toUpperCase()}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            {hasPerm('/dancer/card') && (
              <TouchableOpacity style={styles.qrBlock} onPress={() => nav('card')} activeOpacity={0.85}>
                <Text style={styles.qrLabel}>Mon QR Code</Text>
                <View style={styles.qrBox}>
                  <QRCode
                    value={selectedDancer.id}
                    size={80}
                    color="#000000"
                    backgroundColor="#FFFFFF"
                  />
                </View>
              </TouchableOpacity>
            )}
          </View>

          <Text style={styles.welcome}>Bienvenue</Text>
          <Text style={styles.name}>{selectedDancer.firstName}</Text>
        </View>

        {/* ── Cotisation en attente ── */}
        {cotisationSeasonLabel && (
          <View style={[styles.section, { marginTop: 28 }]}>
            <TouchableOpacity style={styles.cotisationCard} onPress={() => nav('membership-create')} activeOpacity={0.9}>
              <View style={styles.cotisationHeaderRow}>
                <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                  <Path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                    stroke={Colors.white} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"/>
                </Svg>
                <Text style={styles.cotisationTitle}>Inscription {cotisationSeasonLabel}</Text>
              </View>
              <Text style={styles.cotisationSub}>Merci de compléter vos infos et de choisir votre paiement</Text>
              <View style={styles.cotisationBtn}>
                <Text style={styles.cotisationBtnText}>Je m'inscris</Text>
              </View>
            </TouchableOpacity>
          </View>
        )}

        {/* ── Actualités ── */}
        <View style={[styles.section, { marginTop: cotisationSeasonLabel ? 30 : 42 }]}>
          <View style={styles.actu}>
            <View style={styles.actuBadgeRow}>
              <View style={styles.actuBadge}>
                <Text style={styles.actuBadgeText}>Actualités</Text>
              </View>
              {isAdmin && (
                <TouchableOpacity style={styles.actuAddBtn} onPress={openSheet} activeOpacity={0.75}>
                  <Svg width={14} height={14} viewBox="0 0 14 14" fill="none">
                    <Path d="M7 1v12M1 7h12" stroke="white" strokeWidth={2} strokeLinecap="round"/>
                  </Svg>
                </TouchableOpacity>
              )}
            </View>
            <View style={styles.actuCard}>
              {announcements.length === 0 ? (
                <Text style={styles.actuEmpty}>Aucune actualité pour le moment.</Text>
              ) : (
                announcements.map((a, i) => (
                  <TouchableOpacity
                    key={a.id}
                    style={[styles.actuItem, i < announcements.length - 1 && styles.actuItemBorder]}
                    onLongPress={isAdmin ? () => handleDelete(a) : undefined}
                    activeOpacity={isAdmin ? 0.6 : 1}
                    delayLongPress={400}
                  >
                    <Text style={styles.actuTitle}>{a.title}</Text>
                    <Text style={styles.actuBody}>{a.body}</Text>
                    {isAdmin && (
                      <Text style={styles.actuHint}>Appui long pour supprimer</Text>
                    )}
                  </TouchableOpacity>
                ))
              )}
            </View>
          </View>
        </View>

        {/* ── Cartes action ── */}
        <View style={styles.section}>
          {hasPerm('/planning') && (
            <TouchableOpacity style={styles.actionCard} onPress={() => nav('planning')} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Agenda</Text>
              <CalendarIcon />
            </TouchableOpacity>
          )}

          {hasPerm('/media') && (
            <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={() => nav('videos')} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Mes vidéos</Text>
              <VideoIcon />
            </TouchableOpacity>
          )}

          {hasPerm('/audio') && (
            <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={() => nav('audios')} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Mes audios</Text>
              <AudioIcon />
            </TouchableOpacity>
          )}

          {hasPerm('/trombinoscope') && (
            <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={() => nav('trombinoscope')} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Trombinoscope</Text>
              <UsersIcon />
            </TouchableOpacity>
          )}

          <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={() => nav('profile')} activeOpacity={0.85}>
            <CardWaves />
            <Text style={styles.actionLabel}>Mon espace</Text>
            <DocIcon />
          </TouchableOpacity>

          {dancers.length > 1 && (
            <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={handleChangeDancer} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Changer de danseur</Text>
              <SwitchIcon />
            </TouchableOpacity>
          )}

          {hasPerm('/kiosk') && (
            <TouchableOpacity style={[styles.actionCard, { marginTop: 12 }]} onPress={() => nav('kiosk')} activeOpacity={0.85}>
              <CardWaves />
              <Text style={styles.actionLabel}>Kiosque de pointage</Text>
              <KioskIcon />
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.logoutRow} onPress={handleSignOut} activeOpacity={0.75}>
            <Text style={styles.logoutText}>Se déconnecter</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      <BottomTabBar dancerId={id!} active="home" bottomInset={insets.bottom} />

      {/* ── Bottom sheet création actualité ── */}
      {sheetOpen && (
        <View style={styles.sheetOverlay} pointerEvents="box-none">
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={closeSheet} />
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={styles.sheetKAV}
          >
            <View style={styles.sheet}>
              <View style={styles.sheetHandle} />
              <Text style={styles.sheetTitle}>Nouvelle actualité</Text>

              <Text style={styles.sheetLabel}>Titre</Text>
              <TextInput
                style={styles.sheetInput}
                value={title}
                onChangeText={setTitle}
                placeholder="Titre de l'actualité"
                placeholderTextColor={Colors.textSecondary}
                maxLength={100}
                returnKeyType="next"
              />

              <Text style={styles.sheetLabel}>Contenu</Text>
              <TextInput
                style={[styles.sheetInput, styles.sheetTextarea]}
                value={body}
                onChangeText={setBody}
                placeholder="Texte de l'actualité…"
                placeholderTextColor={Colors.textSecondary}
                maxLength={500}
                multiline
                returnKeyType="done"
              />

              <View style={styles.sheetActions}>
                <TouchableOpacity style={styles.sheetCancel} onPress={closeSheet}>
                  <Text style={styles.sheetCancelText}>Annuler</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.sheetPublish, (!title.trim() || !body.trim() || saving) && styles.sheetPublishDisabled]}
                  onPress={handlePublish}
                  disabled={!title.trim() || !body.trim() || saving}
                >
                  {saving
                    ? <ActivityIndicator color="#fff" size="small" />
                    : <Text style={styles.sheetPublishText}>Publier</Text>
                  }
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
      )}
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.background },
  scroll: { flex: 1 },

  // Header
  header: {
    paddingHorizontal: 20,
    paddingBottom: 56,
    overflow: 'hidden',
  },
  headerWave: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 44,
  },
  headerTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 16,
  },
  photoWrapper: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 3,
    borderColor: Colors.orange,
    overflow: 'hidden',
    backgroundColor: Colors.white,
  },
  photo: { width: '100%', height: '100%', borderRadius: 48 },
  photoFallback: {
    backgroundColor: Colors.cardTeal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoInitials: { color: '#fff', fontSize: 28, fontWeight: '700' },
  qrBlock: { alignItems: 'flex-end' },
  qrLabel: { fontSize: 13, color: Colors.text, marginBottom: 6 },
  qrBox: {
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    padding: 8,
  },
  welcome: {
    fontSize: 36,
    fontWeight: '800',
    color: Colors.welcomeText,
    marginBottom: 2,
  },
  name: { fontSize: 22, fontWeight: '600', color: Colors.text },

  // Cotisation en attente
  cotisationCard: {
    backgroundColor: Colors.cotisation,
    borderRadius: 18,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 4,
  },
  cotisationHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  cotisationTitle: { fontSize: 15, fontWeight: '700', color: Colors.white },
  cotisationSub: { fontSize: 13, color: 'rgba(255,255,255,0.85)', marginBottom: 12 },
  cotisationBtn: {
    backgroundColor: Colors.white,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  cotisationBtnText: { fontSize: 14, fontWeight: '600', color: Colors.cotisationDark },

  // Actualités
  section: { paddingHorizontal: 20, marginTop: 28 },
  actu: { position: 'relative' },
  actuBadgeRow: {
    position: 'absolute',
    top: -14,
    left: 16,
    right: 16,
    zIndex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actuBadge: {
    backgroundColor: Colors.orange,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 5,
  },
  actuBadgeText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  actuAddBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Colors.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actuCard: {
    backgroundColor: Colors.white,
    borderRadius: 18,
    padding: 20,
    paddingTop: 26,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  actuEmpty: { color: Colors.textSecondary, fontSize: 14, textAlign: 'center', paddingVertical: 8 },
  actuItem: { paddingVertical: 8 },
  actuItemBorder: { borderBottomWidth: 1, borderBottomColor: '#F0EDE8' },
  actuTitle: { fontSize: 15, fontWeight: '700', color: Colors.text },
  actuBody: { fontSize: 14, color: Colors.textSecondary, marginTop: 2 },
  actuHint: { fontSize: 10, color: '#C8C4BC', marginTop: 4 },

  // Action cards
  actionCard: {
    backgroundColor: Colors.cardTeal,
    borderRadius: 18,
    height: 88,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 4,
  },
  actionLabel: { fontSize: 17, fontWeight: '700', color: '#fff', flex: 1 },

  logoutRow: { alignItems: 'center', paddingVertical: 18, marginTop: 12 },
  logoutText: { fontSize: 14, fontWeight: '500', color: '#EF4444' },

  // Bottom sheet
  sheetOverlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
    zIndex: 100,
  },
  sheetKAV: { width: '100%' },
  sheet: {
    backgroundColor: Colors.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: 36,
  },
  sheetHandle: {
    width: 36, height: 4,
    backgroundColor: '#E0DDD8',
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 20,
  },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: Colors.text, marginBottom: 20 },
  sheetLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 },
  sheetInput: {
    borderWidth: 1,
    borderColor: '#E8E4DF',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    color: Colors.text,
    backgroundColor: '#FAFAF8',
    marginBottom: 16,
  },
  sheetTextarea: { height: 100, textAlignVertical: 'top' },
  sheetActions: { flexDirection: 'row', gap: 12, marginTop: 4 },
  sheetCancel: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: '#F0EDE8',
    alignItems: 'center',
  },
  sheetCancelText: { fontSize: 15, fontWeight: '600', color: Colors.textSecondary },
  sheetPublish: {
    flex: 2,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: Colors.orange,
    alignItems: 'center',
  },
  sheetPublishDisabled: { opacity: 0.45 },
  sheetPublishText: { fontSize: 15, fontWeight: '700', color: '#fff' },
});
