import { createMediaCache, type MediaDownload } from '@/lib/mediaCache';

// Vidéos gardées sur le téléphone : 300 Mo au plus (voir @/lib/mediaCache).
const cache = createMediaCache({ folder: 'offline-video', indexKey: 'cdcv_offline_videos', maxBytes: 300 * 1024 * 1024 });

export type VideoDownload = MediaDownload;
export const configureVideoCache = cache.configure;
export const getLocalVideo = cache.getLocal;
export const hasLocalVideo = cache.hasLocal;
export const downloadVideo = cache.download;
