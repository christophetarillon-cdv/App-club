// Passe l'URL du PDF à l'écran pdf-viewer sans passer par les paramètres de
// route : expo-router décode les %2F des URLs Firebase Storage, ce qui casse
// le lien (le fichier n'est plus trouvé).
export interface PdfViewerRequest { url: string; title: string; fileName: string; }

let current: PdfViewerRequest | null = null;

export function setPdfViewerRequest(req: PdfViewerRequest) { current = req; }
export function getPdfViewerRequest(): PdfViewerRequest | null { return current; }
