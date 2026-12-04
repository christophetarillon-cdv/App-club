import { useEffect, useRef, useState } from 'react';
import { Animated, Text, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsOffline } from '@/lib/offline';

const SHOW_MS = 4000;

// Message bref affiché au moment où le réseau disparaît (ou à l'ouverture sans
// réseau), puis masqué : il ne doit pas rester sur les boutons. Ensuite, chaque
// action qui a besoin d'Internet affiche sa propre alerte « Pas de réseau ».
export default function OfflineBanner() {
  const insets = useSafeAreaInsets();
  const offline = useIsOffline();
  const [visible, setVisible] = useState(false);
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!offline) { setVisible(false); opacity.setValue(0); return; }
    setVisible(true);
    Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    const t = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 300, useNativeDriver: true })
        .start(() => setVisible(false));
    }, SHOW_MS);
    return () => clearTimeout(t);
  }, [offline, opacity]);

  if (!visible) return null;
  return (
    <Animated.View style={[styles.wrap, { bottom: insets.bottom + 92, opacity }]} pointerEvents="none">
      <Animated.View style={styles.pill}>
        <Text style={styles.title}>Pas de réseau</Text>
        <Text style={styles.text}>QR code, licence, vidéos et audios déjà lus restent disponibles</Text>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 9998, elevation: 9998 },
  pill: {
    backgroundColor: '#1F2937', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6,
    alignItems: 'center', maxWidth: '92%',
  },
  title: { color: '#fff', fontSize: 12, fontWeight: '700' },
  text: { color: '#E5E7EB', fontSize: 11, marginTop: 1, textAlign: 'center' },
});
