import { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import * as FileSystem from 'expo-file-system/legacy';
import Svg, { Path } from 'react-native-svg';
import { Colors } from '@/constants/Colors';
import { saveDownloadedFile } from '@/lib/downloadFile';
import { getPdfViewerRequest } from '@/lib/pdfViewerStore';
import { getOfflinePdf, ensureOfflinePdf, loadPdfEngine, ensurePdfEngine } from '@/lib/pdfOffline';
import { reportNetworkFailure } from '@/lib/offline';

// Visionneuse PDF intégrée : Android ne sait pas afficher un PDF dans une
// WebView, et l'ouvrir via le navigateur le télécharge. On télécharge donc
// le fichier ici, puis pdf.js le dessine page par page dans la WebView — ce
// qui fonctionne aussi sur iOS et passe en OTA.
//
// Hors ligne : le PDF est gardé sur le téléphone (documentDirectory, voir
// @/lib/pdfOffline) et pdf.js, gardé lui aussi, est inséré directement dans
// la page (worker exécuté dans la page via globalThis.pdfjsWorker), sans
// aucun appel réseau. Le CDN ne sert plus qu'en secours si le moteur n'a pas
// encore pu être enregistré.

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';

// Neutralise toute balise fermante </script> à l'intérieur du code inséré.
const inline = (code: string) => code.replace(/<\/(script)/gi, '<\\/$1');

function buildHtml(base64: string, engine: { worker: string; lib: string } | null) {
  const scripts = engine
    ? `<script>${inline(engine.worker)}</script><script>${inline(engine.lib)}</script>`
    : `<script src="${PDFJS}/pdf.min.js"></script>`;
  return `<!doctype html><html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, user-scalable=yes">
<style>
  html,body{margin:0;padding:0;background:#E5E7EB;}
  #pages{padding:12px 8px 32px;display:flex;flex-direction:column;align-items:center;gap:12px;}
  canvas{width:100%;height:auto;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.15);border-radius:4px;}
</style>
${scripts}
</head><body><div id="pages"></div>
<script>
  function post(m){ window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  (async function(){
    try {
      if (!globalThis.pdfjsWorker) pdfjsLib.GlobalWorkerOptions.workerSrc = '${PDFJS}/pdf.worker.min.js';
      var bin = atob('${base64}');
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      var container = document.getElementById('pages');
      var cssWidth = container.clientWidth - 16;
      var ratio = Math.min(window.devicePixelRatio || 1, 3);
      for (var n = 1; n <= pdf.numPages; n++) {
        var page = await pdf.getPage(n);
        var base = page.getViewport({ scale: 1 });
        // Rendu 2x la largeur écran pour rester net en zoomant
        var viewport = page.getViewport({ scale: (cssWidth / base.width) * ratio * 2 });
        var canvas = document.createElement('canvas');
        canvas.width = viewport.width; canvas.height = viewport.height;
        container.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: viewport }).promise;
        if (n === 1) post({ type: 'ready' });
      }
    } catch (e) { post({ type: 'error', message: String(e && e.message || e) }); }
  })();
</script></body></html>`;
}

export default function PdfViewerScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [req] = useState(getPdfViewerRequest);
  const url = req?.url;
  const title = req?.title;
  const fileName = req?.fileName;

  const [localUri, setLocalUri] = useState<string | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const safeName = (fileName || 'document.pdf').replace(/[^\w.\-]+/g, '_');

  useEffect(() => {
    if (!url) { setError('Document introuvable. Revenez en arrière et réessayez.'); return; }
    let cancelled = false;
    (async () => {
      try {
        // Déjà sur le téléphone ? Sinon téléchargé et gardé (hors ligne ensuite).
        let path = await getOfflinePdf(url);
        if (!path) {
          try {
            path = await ensureOfflinePdf(url);
          } catch (e) {
            reportNetworkFailure();
            if (!cancelled) setError("Pas de réseau : ce document n'est pas encore enregistré sur ton téléphone. Il sera disponible dès que tu auras du réseau.");
            return;
          }
        }
        let engine = await loadPdfEngine();
        if (!engine) {
          await ensurePdfEngine().catch(() => {});
          engine = await loadPdfEngine();
        }
        const b64 = await FileSystem.readAsStringAsync(path, { encoding: FileSystem.EncodingType.Base64 });
        if (cancelled) return;
        setLocalUri(path);
        setHtml(buildHtml(b64, engine));
      } catch (e) {
        console.warn('[pdf-viewer] open failed', e);
        if (!cancelled) setError("Impossible d'ouvrir le document.");
      }
    })();
    return () => { cancelled = true; };
  }, [url]);

  async function onSave() {
    if (!localUri) return;
    setSaving(true);
    try {
      const r = await saveDownloadedFile(localUri, safeName, 'application/pdf');
      if (r === 'saved') Alert.alert('Document enregistré', `${safeName} a été enregistré sur votre téléphone.`);
    } catch {
      Alert.alert('Erreur', "Le document n'a pas pu être enregistré.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.root}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <TouchableOpacity style={styles.back} onPress={() => router.back()} activeOpacity={0.7} hitSlop={10}>
          <Text style={styles.backChevron}>‹</Text>
          <Text style={styles.title} numberOfLines={1}>{title || 'Document'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.saveBtn, !localUri && { opacity: 0.4 }]}
          onPress={onSave}
          disabled={!localUri || saving}
          activeOpacity={0.75}
        >
          {saving ? <ActivityIndicator size="small" color="#fff" /> : (
            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
              <Path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              <Path d="M7 10l5 5 5-5M12 15V3" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          )}
        </TouchableOpacity>
      </View>

      {error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {html && (
            <WebView
              originWhitelist={['*']}
              source={{ html }}
              style={{ flex: 1, backgroundColor: '#E5E7EB' }}
              setBuiltInZoomControls
              setDisplayZoomControls={false}
              onMessage={e => {
                try {
                  const m = JSON.parse(e.nativeEvent.data);
                  if (m.type === 'ready') setRendered(true);
                  if (m.type === 'error') setError("Le document n'a pas pu être affiché.");
                } catch { /* ignore */ }
              }}
            />
          )}
          {!rendered && (
            <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
              <ActivityIndicator size="large" color="#2F86C0" />
              <Text style={styles.loadingText}>Chargement du document…</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#E5E7EB' },
  header: {
    backgroundColor: '#2F86C0', paddingHorizontal: 16, paddingBottom: 12,
    flexDirection: 'row', alignItems: 'center', gap: 12,
  },
  back: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  backChevron: { color: '#fff', fontSize: 30, lineHeight: 32, fontWeight: '300' },
  title: { flex: 1, color: '#fff', fontSize: 17, fontWeight: '600' },
  saveBtn: {
    width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#E5E7EB' },
  loadingText: { marginTop: 12, color: Colors.textSecondary, fontSize: 14 },
  errorText: { color: Colors.text, fontSize: 15, textAlign: 'center' },
});
