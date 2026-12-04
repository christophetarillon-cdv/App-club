import { useEffect, useState } from 'react';
import { Alert, AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Timestamp } from 'firebase/firestore';

// ── Mode hors ligne ──────────────────────────────────────────────────────────
// Firestore n'a pas de cache persistant en React Native (cache mémoire
// seulement) : sans réseau, une app fraîchement ouverte n'a aucune donnée.
// On garde donc nous-mêmes, dans AsyncStorage, la dernière version des
// données indispensables hors ligne (compte, danseurs → QR code ; documents →
// licence ; liste des vidéos), et on prévient l'utilisateur quand il tente
// une action qui demande du réseau.

// ── Cache local (JSON + Timestamps Firestore) ─────────────────────────────────

const PREFIX = 'cdcv_offline_';

function encode(value: unknown): unknown {
  if (value instanceof Timestamp) return { __ts: [value.seconds, value.nanoseconds] };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = encode(v);
    return out;
  }
  return value;
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const ts = (value as { __ts?: [number, number] }).__ts;
    if (Array.isArray(ts)) return new Timestamp(ts[0], ts[1]);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = decode(v);
    return out;
  }
  return value;
}

export async function saveOffline(key: string, data: unknown): Promise<void> {
  try { await AsyncStorage.setItem(PREFIX + key, JSON.stringify(encode(data))); } catch { /* best-effort */ }
}

export async function loadOffline<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    return raw ? (decode(JSON.parse(raw)) as T) : null;
  } catch { return null; }
}

/** Supprime toutes les données hors ligne d'un compte (déconnexion). */
export async function clearOfflineForUser(uid: string): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter(k => k.startsWith(PREFIX) && k.includes(uid));
    if (mine.length) await AsyncStorage.multiRemove(mine);
  } catch { /* best-effort */ }
}

/**
 * Sans réseau, getDocs() ne lève pas toujours d'erreur : il peut renvoyer le
 * contenu du cache mémoire de Firestore, vide au démarrage. Un résultat
 * « depuis le cache » ne doit jamais écraser les données gardées : on le
 * traite comme une absence de réseau.
 */
export function assertFromServer(...snaps: { metadata: { fromCache: boolean } }[]): void {
  if (snaps.some(s => s.metadata.fromCache)) {
    reportNetworkFailure();
    throw new Error('offline');
  }
}

// ── État du réseau ────────────────────────────────────────────────────────────
// Pas de module natif NetInfo dans l'app installée (il faudrait passer par les
// stores) : on teste la connexion avec une petite requête « 204 » de Google,
// au démarrage, au retour au premier plan, puis régulièrement.

type NetState = boolean | null; // null = pas encore testé
let online: NetState = null;
const listeners = new Set<(o: boolean) => void>();
let checking: Promise<boolean> | null = null;

function setOnline(value: boolean) {
  if (online === value) return;
  online = value;
  listeners.forEach(l => l(value));
}

export function checkOnline(): Promise<boolean> {
  if (checking) return checking;
  checking = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch('https://clients3.google.com/generate_204', {
        method: 'HEAD', cache: 'no-store', signal: ctrl.signal,
      });
      setOnline(res.status === 204 || res.ok);
    } catch {
      setOnline(false);
    } finally {
      clearTimeout(timer);
      checking = null;
    }
    return online === true;
  })();
  return checking;
}

/** À appeler quand une lecture réseau échoue : relance un test immédiat. */
export function reportNetworkFailure() { void checkOnline(); }

export function isKnownOffline(): boolean { return online === false; }

let watcherStarted = false;
function startWatcher() {
  if (watcherStarted) return;
  watcherStarted = true;
  void checkOnline();
  AppState.addEventListener('change', s => { if (s === 'active') void checkOnline(); });
  // Hors ligne : on reteste souvent pour retirer vite le bandeau au retour du
  // réseau ; en ligne : rarement (la requête est minuscule).
  const tick = () => {
    setTimeout(() => {
      if (AppState.currentState === 'active') void checkOnline();
      tick();
    }, online === false ? 10_000 : 60_000);
  };
  tick();
}

export function useIsOffline(): boolean {
  const [offline, setOffline] = useState(online === false);
  useEffect(() => {
    startWatcher();
    const l = (o: boolean) => setOffline(!o);
    listeners.add(l);
    setOffline(online === false);
    return () => { listeners.delete(l); };
  }, []);
  return offline;
}

// ── Messages ─────────────────────────────────────────────────────────────────

export const OFFLINE_AVAILABLE = 'Sans réseau, le QR code, la licence, les vidéos déjà regardées et les audios déjà écoutés restent disponibles.';

export function alertOffline(message?: string) {
  Alert.alert(
    'Pas de réseau',
    `${message ?? 'Cette action a besoin d\'une connexion internet.'}\n\n${OFFLINE_AVAILABLE}`,
  );
}

/**
 * Garde pour les actions qui écrivent en ligne (envoi de message, etc.) :
 * renvoie false et prévient l'utilisateur s'il n'y a pas de réseau.
 */
export async function requireOnline(message?: string): Promise<boolean> {
  const ok = online === true ? true : await checkOnline();
  if (!ok) alertOffline(message);
  return ok;
}
