import { useEffect, useRef } from 'react';
import { Stack, usePathname } from 'expo-router';
import { useIsOffline, alertOffline } from '@/lib/offline';

// Pages lisibles sans réseau (données gardées sur le téléphone) : pas d'alerte.
// Toutes les autres ont besoin d'Internet : ouvertes sans réseau (mode avion),
// on prévient une fois par visite que leur contenu ne peut pas être chargé.
const WORKS_OFFLINE = new Set(['', 'card', 'my-documents', 'pdf-viewer', 'videos', 'audios']);

function useOfflinePageAlert() {
  const pathname = usePathname();
  const offline = useIsOffline();
  const alerted = useRef<string | null>(null);

  useEffect(() => {
    // /dancer/<id>/<page>/… → <page>
    const page = pathname.split('/').filter(Boolean)[2] ?? '';
    if (!offline || WORKS_OFFLINE.has(page)) { if (!offline) alerted.current = null; return; }
    if (alerted.current === pathname) return;
    alerted.current = pathname;
    alertOffline('Tu es en mode avion ou sans réseau : cette page a besoin d\'une connexion internet. Son contenu peut être incomplet ou ne pas s\'afficher.');
  }, [pathname, offline]);
}

export default function DancerLayout() {
  useOfflinePageAlert();
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" options={{ animation: 'none' }} />
      <Stack.Screen name="videos" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="audios" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="planning" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="card" options={{ animation: 'slide_from_bottom', presentation: 'transparentModal' }} />
      <Stack.Screen name="week" options={{ animation: 'slide_from_bottom', presentation: 'transparentModal' }} />
      <Stack.Screen name="session-detail" options={{ animation: 'slide_from_bottom', presentation: 'transparentModal' }} />
      <Stack.Screen name="trombinoscope" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="settings" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="my-documents" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="pdf-viewer" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="library" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="membership" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="membership-create" options={{ animation: 'slide_from_bottom' }} />
      <Stack.Screen name="infos" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="chat" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="kiosk" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="instructor" options={{ animation: 'slide_from_right' }} />
    </Stack>
  );
}
