// Doit rester le tout premier import : surcharge react-native.Text avant que
// quoi que ce soit ne soit rendu (voir le commentaire du fichier).
import '@/lib/androidFontFix';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, View, Text, StyleSheet } from 'react-native';
import { Slot, useRouter, useSegments, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { DancerProvider, useDancer } from '@/contexts/DancerContext';
import { PagePermissionsProvider } from '@/contexts/PagePermissionsContext';
import { Colors } from '@/constants/Colors';
import { registerForPushNotificationsAsync } from '@/lib/pushNotifications';
import { isProdEnvironment, firebaseConfig } from '@/lib/firebase';
import { logEvent, trackedScreenFromPathname } from '@/lib/analytics';
import { useOtaAutoUpdate } from '@/lib/useOtaAutoUpdate';
import OfflineBanner from '@/components/OfflineBanner';
import { useOfflinePrefetch } from '@/lib/offlinePrefetch';
import { configureVideoCache } from '@/lib/videoOffline';
import { configureAudioCache } from '@/lib/audioOffline';

// Repère visuel permanent tant qu'on n'est pas connecté aux vraies données
// (clubvoiron-prod) — pour ne jamais confondre la version test et la vraie
// app, même si les deux sont installées côte à côte sur le même téléphone.
// Affiche le projectId en clair (pas juste "DEV") : ça a servi à diagnostiquer
// un cas où l'app "CDCV Dev" basculait sur les données de prod apres une
// mise a jour OTA — avec juste "DEV" on ne pouvait pas confirmer a l'oeil
// quel projet Firebase etait reellement charge.
function DevBadge() {
  const insets = useSafeAreaInsets();
  if (isProdEnvironment) return null;
  return (
    <View style={[styles.devBadge, { top: insets.top + 6 }]} pointerEvents="none">
      <Text style={styles.devBadgeText}>DEV · {firebaseConfig.projectId}</Text>
    </View>
  );
}

SplashScreen.preventAutoHideAsync().catch(() => {});

function Gate() {
  const { user, account, dancers, loading } = useAuth();
  const { selectedDancer, selectDancer } = useDancer();
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();

  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
    // Avant tout lecteur vidéo (l'API l'exige) : taille max + purge 30 jours.
    void configureVideoCache();
    void configureAudioCache();
  }, []);

  // Garde sur le téléphone la licence (PDF) et le moteur d'affichage PDF,
  // pour qu'ils restent consultables hors ligne.
  useOfflinePrefetch(user?.uid ?? null, dancers);

  useEffect(() => {
    if (user) registerForPushNotificationsAsync(user.uid);
  }, [user]);

  // Redirige vers la bonne conversation au tap d'une notif de message privé
  // — sans ça, l'app rouvrait juste sur son écran habituel, pas sur le fil
  // concerné. dancerId identifie TOUJOURS le danseur dont c'est le fil (voir
  // onPrivateMessageCreated) : si c'est un des miens, c'est ma conversation
  // (vue danseur) ; sinon c'est un tiers dont je suis notifié en tant
  // qu'admin (vue admin, avec les paramètres target*).
  const coldStartHandledRef = useRef(false);
  useEffect(() => {
    if (loading) return;

    const handleResponse = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data as Record<string, unknown> | undefined;
      if (data?.type !== 'private_message') return;
      const dancerId = typeof data.dancerId === 'string' ? data.dancerId : '';
      if (!dancerId) return;

      const isMyOwnThread = dancers.some(d => d.id === dancerId);
      if (isMyOwnThread) {
        selectDancer(dancerId);
        router.push(`/dancer/${dancerId}/chat/admin` as any);
        return;
      }

      const myDancerId = selectedDancer?.id ?? dancers[0]?.id;
      if (!myDancerId) return;
      router.push({
        pathname: `/dancer/${myDancerId}/chat/admin`,
        params: {
          targetDancerId: dancerId,
          targetAccountId: typeof data.accountId === 'string' ? data.accountId : '',
          targetName: typeof data.dancerName === 'string' ? data.dancerName : 'Danseur',
        },
      } as any);
    };

    // Notification tapée pendant que l'app tournait (arrière-plan ou premier plan).
    const sub = Notifications.addNotificationResponseReceivedListener(handleResponse);
    // Notification tapée alors que l'app était fermée (démarrage à froid) :
    // ce cas ne déclenche pas le listener ci-dessus, il faut le lire à part.
    // getLastNotificationResponseAsync() renvoie la MÊME réponse tant qu'aucune
    // nouvelle notif n'est tapée — sans le verrou ci-dessous, chaque
    // ré-exécution de cet effet (dancers/selectedDancer qui changent pendant
    // l'usage normal) reredirigerait vers ce fil, bien après le démarrage.
    if (!coldStartHandledRef.current) {
      coldStartHandledRef.current = true;
      Notifications.getLastNotificationResponseAsync().then(response => {
        if (response) handleResponse(response);
      });
    }
    return () => sub.remove();
  }, [loading, dancers, selectedDancer, selectDancer, router]);

  // Tracing d'usage — un session_start par connexion, un screen_view par
  // écran principal ouvert (voir @/lib/analytics pour la liste suivie).
  const sessionLoggedRef = useRef(false);
  const lastScreenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!user || sessionLoggedRef.current) return;
    sessionLoggedRef.current = true;
    logEvent('session_start', { userId: user.uid });
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const screen = trackedScreenFromPathname(pathname);
    if (!screen || screen === lastScreenRef.current) return;
    lastScreenRef.current = screen;
    logEvent('screen_view', { userId: user.uid, screen });
  }, [user, pathname]);

  // Verrou permanent (pas juste au login) : un danseur peut être marqué
  // "profil à compléter" pendant que l'app est déjà ouverte (cotisation
  // payée par un tiers sans droits d'édition) — grâce aux écouteurs
  // Firestore temps réel de AuthContext, ce check se redéclenche à chaque
  // changement, pas seulement à la connexion.
  const needsProfileCompletion = dancers.some(d => d.profileCompletionRequired);

  useEffect(() => {
    if (loading) return;
    const inAuth = segments[0] === '(auth)';
    const onForcePasswordChange = segments[0] === 'force-password-change';
    const onCompleteProfile = segments[0] === 'complete-profile';

    if (user && inAuth) {
      router.replace('/');
    } else if (!user && !inAuth) {
      router.replace('/(auth)/login');
    } else if (user && account?.mustChangePassword && !onForcePasswordChange) {
      router.replace('/force-password-change');
    } else if (user && needsProfileCompletion && !onForcePasswordChange && !onCompleteProfile) {
      router.replace('/complete-profile');
    }
  }, [user, account, needsProfileCompletion, loading, segments]);

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background }}>
        <ActivityIndicator color={Colors.primary} size="large" />
        <Text style={{ marginTop: 16, color: Colors.textSecondary, fontSize: 14 }}>Connexion…</Text>
      </View>
    );
  }

  return <Slot />;
}

export default function RootLayout() {
  useOtaAutoUpdate();
  return (
    <AuthProvider>
      <DancerProvider>
        <PagePermissionsProvider>
          <StatusBar style="dark" />
          <Gate />
          <OfflineBanner />
          <DevBadge />
        </PagePermissionsProvider>
      </DancerProvider>
    </AuthProvider>
  );
}

const styles = StyleSheet.create({
  devBadge: {
    position: 'absolute',
    right: 10,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 20,
    backgroundColor: '#EF4444',
    zIndex: 9999,
    elevation: 9999,
  },
  devBadgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
});
