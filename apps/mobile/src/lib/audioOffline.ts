import { createMediaCache, type MediaDownload } from '@/lib/mediaCache';

// Audios gardés sur le téléphone : 100 Mo au plus, en plus des vidéos
// (un audio pèse ~3 Mo ; voir @/lib/mediaCache).
const cache = createMediaCache({ folder: 'offline-audio', indexKey: 'cdcv_offline_audios', maxBytes: 100 * 1024 * 1024 });

export type AudioDownload = MediaDownload;
export const configureAudioCache = cache.configure;
export const getLocalAudio = cache.getLocal;
export const hasLocalAudio = cache.hasLocal;
export const downloadAudio = cache.download;
