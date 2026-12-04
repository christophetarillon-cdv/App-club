import { useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Animated, Dimensions,
  PanResponder, BackHandler, Alert, ActivityIndicator, ScrollView, TextInput,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import Slider from '@react-native-community/slider';
import * as FileSystem from 'expo-file-system/legacy';
import { saveDownloadedFile } from '@/lib/downloadFile';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors } from '@/constants/Colors';
import type { Media } from '@cdv/types';
import { useIsOffline, requireOnline, checkOnline as requireOnlineSilent } from '@/lib/offline';
import { getLocalVideo, downloadVideo, type VideoDownload } from '@/lib/videoOffline';

const { height: SCREEN_H } = Dimensions.get('window');
const SHEET_H = Math.round(SCREEN_H * 0.86);
const SPEED_PRESETS = [0.75, 1, 1.25, 1.5];

export default function VideoPlayerSheet({
  video, styleColor, seasonBadge, onClose, onDelete, onRename,
}: {
  video: Media;
  styleColor: string;
  seasonBadge: string;
  onClose: () => void;
  onDelete?: () => void;
  onRename?: (newTitle: string) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const translateY = useRef(new Animated.Value(SHEET_H)).current;
  const backdrop = useRef(new Animated.Value(0)).current;

  const [speed, setSpeed] = useState(1);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(video.title);
  const [savingTitle, setSavingTitle] = useState(false);

  // La vidéo est lue depuis un fichier du téléphone (voir @/lib/videoOffline) :
  // déjà enregistrée → lecture immédiate, en ligne comme hors ligne ; sinon
  // elle est d'abord téléchargée (pourcentage affiché), puis lue. En cas
  // d'échec du téléchargement avec du réseau, lecture directe en ligne.
  const player = useVideoPlayer(null, p => { p.loop = false; });
  const offline = useIsOffline();
  const [localFile, setLocalFile] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(true);
  const [prepProgress, setPrepProgress] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let dl: VideoDownload | null = null;
    const play = async (uri: string) => {
      if (cancelled) return;
      setPreparing(false);
      await player.replaceAsync({ uri });
      if (!cancelled) player.play();
    };
    (async () => {
      const local = await getLocalVideo(video.id, video.sourceUrl);
      if (local) { setLocalFile(local); await play(local); return; }
      if (cancelled) return;
      dl = downloadVideo(video.id, video.sourceUrl, p => { if (!cancelled) setPrepProgress(p); });
      try {
        const file = await dl.promise;
        if (cancelled) return;
        setLocalFile(file);
        await play(file);
      } catch {
        if (cancelled) return;
        if (await requireOnlineSilent()) await play(video.sourceUrl);
        else { setPreparing(false); setUnavailable(true); }
      }
    })();
    return () => { cancelled = true; dl?.cancel(); };
  }, [player, video.id, video.sourceUrl]);

  // Animation d'entrée
  useEffect(() => {
    Animated.parallel([
      Animated.spring(translateY, { toValue: 0, useNativeDriver: true, bounciness: 4 }),
      Animated.timing(backdrop, { toValue: 1, duration: 220, useNativeDriver: true }),
    ]).start();
  }, []);

  const close = () => {
    Animated.parallel([
      Animated.timing(translateY, { toValue: SHEET_H, duration: 220, useNativeDriver: true }),
      Animated.timing(backdrop, { toValue: 0, duration: 200, useNativeDriver: true }),
    ]).start(() => onClose());
  };

  // Bouton retour Android
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => sub.remove();
  }, []);

  // Glisser pour fermer (sur la poignée)
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6,
    onPanResponderMove: (_, g) => { if (g.dy > 0) translateY.setValue(g.dy); },
    onPanResponderRelease: (_, g) => {
      if (g.dy > 120) close();
      else Animated.spring(translateY, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
    },
  })).current;

  const changeSpeed = (v: number) => {
    const r = Math.max(0.25, Math.min(2, Math.round(v * 100) / 100));
    setSpeed(r);
    player.playbackRate = r;
  };

  const handleSaveTitle = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || !onRename) return;
    setSavingTitle(true);
    try {
      await onRename(trimmed);
      setEditingTitle(false);
    } catch (e: any) {
      // Hors ligne : requireOnline a déjà prévenu l'utilisateur.
      if (e?.message !== 'offline') Alert.alert('Erreur', 'Impossible de renommer la vidéo.');
    } finally {
      setSavingTitle(false);
    }
  };

  const handleDownload = async () => {
    const safeName = video.title.replace(/[^a-zA-Z0-9._-]/g, '_') || 'video';
    // Déjà sur le téléphone : on l'enregistre directement, sans réseau.
    if (localFile) {
      try {
        const outcome = await saveDownloadedFile(localFile, `${safeName}.mp4`, 'video/mp4');
        if (outcome === 'saved') Alert.alert('Téléchargée', 'La vidéo a été enregistrée dans ton dossier de téléchargements.');
      } catch { Alert.alert('Erreur', 'Enregistrement impossible.'); }
      return;
    }
    if (!(await requireOnline('Le téléchargement de la vidéo a besoin d\'une connexion internet.'))) return;
    setDownloading(true);
    try {
      const safe = video.title.replace(/[^a-zA-Z0-9._-]/g, '_');
      const dest = `${FileSystem.cacheDirectory}${safe || 'video'}.mp4`;
      // Téléchargement resumable : reprend au lieu d'échouer si l'app passe en
      // arrière-plan ou si le téléphone se met en veille pendant le transfert.
      const dl = FileSystem.createDownloadResumable(
        video.sourceUrl, dest, {},
        ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
          if (totalBytesExpectedToWrite > 0) setDownloadProgress(totalBytesWritten / totalBytesExpectedToWrite);
        },
      );
      const result = await dl.downloadAsync();
      const uri = result?.uri;
      if (!uri) throw new Error('Téléchargement échoué');
      const outcome = await saveDownloadedFile(uri, `${safe || 'video'}.mp4`, 'video/mp4');
      if (outcome === 'saved') Alert.alert('Téléchargée', 'La vidéo a été enregistrée dans ton dossier de téléchargements.');
    } catch {
      Alert.alert('Erreur', 'Téléchargement impossible.');
    } finally {
      setDownloading(false);
      setDownloadProgress(0);
    }
  };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View style={[styles.backdrop, { opacity: backdrop }]}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={close} />
      </Animated.View>

      <Animated.View style={[styles.sheet, { height: SHEET_H, paddingBottom: insets.bottom + 16, transform: [{ translateY }] }]}>
        <View {...pan.panHandlers} style={styles.handleZone}>
          <View style={styles.handle} />
        </View>

        <ScrollView showsVerticalScrollIndicator={false}>
          <View style={styles.videoWrap}>
            <VideoView style={styles.video} player={player} nativeControls allowsFullscreen contentFit="contain" />
            {preparing && (
              <View style={styles.prepOverlay}>
                <ActivityIndicator color="#fff" />
                <Text style={styles.prepText}>
                  {prepProgress > 0 ? `Chargement de la vidéo… ${Math.round(prepProgress * 100)} %` : 'Chargement de la vidéo…'}
                </Text>
              </View>
            )}
          </View>
          {unavailable && (
            <View style={styles.offlineNote}>
              <Text style={styles.offlineNoteText}>
                {offline
                  ? "Pas de réseau : cette vidéo n'est pas enregistrée sur ton téléphone. Elle sera lisible dès que tu auras du réseau."
                  : 'Lecture impossible pour le moment. Réessaie dans quelques instants.'}
              </Text>
            </View>
          )}

          <View style={styles.meta}>
            {editingTitle ? (
              <View>
                <TextInput
                  style={styles.titleInput}
                  value={titleDraft}
                  onChangeText={setTitleDraft}
                  autoFocus
                  editable={!savingTitle}
                />
                <View style={styles.titleEditRow}>
                  <TouchableOpacity onPress={handleSaveTitle} disabled={savingTitle || !titleDraft.trim()}>
                    <Text style={[styles.titleEditSave, (savingTitle || !titleDraft.trim()) && { opacity: 0.4 }]}>
                      {savingTitle ? 'Enregistrement…' : 'Enregistrer'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => { setTitleDraft(video.title); setEditingTitle(false); }} disabled={savingTitle}>
                    <Text style={styles.titleEditCancel}>Annuler</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.titleRow}>
                <Text style={styles.title}>{video.title}</Text>
                {onRename && (
                  <TouchableOpacity onPress={() => { setTitleDraft(video.title); setEditingTitle(true); }} hitSlop={8}>
                    <Text style={styles.editIcon}>✎</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            <View style={styles.chips}>
              <View style={[styles.chip, { backgroundColor: styleColor + '22' }]}>
                <Text style={[styles.chipText, { color: styleColor }]}>{seasonBadge}</Text>
              </View>
            </View>
            {video.description ? <Text style={styles.desc}>{video.description}</Text> : null}
          </View>

          {/* Vitesse de lecture */}
          <View style={styles.speedCard}>
            <View style={styles.speedHeader}>
              <Text style={styles.speedLabel}>Vitesse de lecture</Text>
              <TouchableOpacity onPress={() => changeSpeed(1)}>
                <Text style={styles.speedValue}>{Math.round(speed * 100)}%</Text>
              </TouchableOpacity>
            </View>
            <Slider
              style={{ height: 36 }}
              minimumValue={0.25}
              maximumValue={2}
              step={0.01}
              value={speed}
              onValueChange={changeSpeed}
              minimumTrackTintColor="#2F86C0"
              maximumTrackTintColor="#E5E7EB"
              thumbTintColor="#2F86C0"
            />
            <View style={styles.speedMarks}>
              <Text style={styles.speedMark}>25%</Text>
              <Text style={styles.speedMark}>100%</Text>
              <Text style={styles.speedMark}>200%</Text>
            </View>
            <View style={styles.presets}>
              {SPEED_PRESETS.map(p => {
                const active = Math.abs(speed - p) < 0.005;
                return (
                  <TouchableOpacity key={p} style={[styles.preset, active && styles.presetActive]} onPress={() => changeSpeed(p)}>
                    <Text style={[styles.presetText, active && styles.presetTextActive]}>{Math.round(p * 100)}%</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <TouchableOpacity style={styles.downloadBtn} onPress={handleDownload} disabled={downloading} activeOpacity={0.85}>
            <Text style={styles.downloadText}>
              {downloading ? `Téléchargement… ${Math.round(downloadProgress * 100)}%` : 'Télécharger la vidéo'}
            </Text>
          </TouchableOpacity>

          {onDelete && (
            <TouchableOpacity style={styles.deleteBtn} onPress={onDelete} disabled={downloading} activeOpacity={0.85}>
              <Text style={styles.deleteText}>Supprimer la vidéo</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: Colors.background,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: 16,
  },
  handleZone: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#D3D1C7' },

  videoWrap: { height: 200, borderRadius: 16, overflow: 'hidden', backgroundColor: '#1A1A2E' },
  video: { width: '100%', height: '100%' },

  prepOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1A1A2E', gap: 10 },
  prepText: { color: '#fff', fontSize: 13 },
  offlineNote: { marginTop: 10, backgroundColor: '#FEF3C7', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  offlineNoteText: { fontSize: 12, color: '#92400E', lineHeight: 17 },
  meta: { paddingTop: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 18, fontWeight: '600', color: Colors.text, flexShrink: 1 },
  editIcon: { fontSize: 16, color: Colors.textSecondary },
  titleInput: {
    fontSize: 18, fontWeight: '600', color: Colors.text,
    borderWidth: 1, borderColor: '#2F86C0', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6,
  },
  titleEditRow: { flexDirection: 'row', gap: 16, marginTop: 8 },
  titleEditSave: { fontSize: 14, fontWeight: '600', color: '#2F86C0' },
  titleEditCancel: { fontSize: 14, color: Colors.textSecondary },
  chips: { flexDirection: 'row', gap: 7, marginTop: 8 },
  chip: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12 },
  chipText: { fontSize: 11, fontWeight: '500' },
  desc: { fontSize: 14, color: Colors.textSecondary, marginTop: 10, lineHeight: 20 },

  speedCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: 'rgba(0,0,0,0.07)', borderRadius: 16, padding: 14, marginTop: 16 },
  speedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  speedLabel: { fontSize: 13, fontWeight: '500', color: Colors.textSecondary },
  speedValue: { fontSize: 18, fontWeight: '700', color: '#2F86C0' },
  speedMarks: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  speedMark: { fontSize: 10, color: Colors.textLight },
  presets: { flexDirection: 'row', gap: 7, marginTop: 12 },
  preset: { flex: 1, alignItems: 'center', paddingVertical: 6, borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10 },
  presetActive: { backgroundColor: '#2F86C0', borderColor: '#2F86C0' },
  presetText: { fontSize: 12, color: Colors.textSecondary },
  presetTextActive: { color: '#fff', fontWeight: '500' },

  downloadBtn: { backgroundColor: Colors.orange, borderRadius: 14, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  downloadText: { color: '#fff', fontSize: 15, fontWeight: '600' },

  deleteBtn: { borderWidth: 1, borderColor: '#E5484D', borderRadius: 14, paddingVertical: 13, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  deleteText: { color: '#E5484D', fontSize: 15, fontWeight: '600' },
});
