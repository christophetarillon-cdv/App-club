import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { doc, updateDoc, arrayUnion } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { signOut } from 'firebase/auth';
import { auth, db, functions } from './firebase';

async function currentExpoToken(): Promise<string | null> {
  const projectId = Constants.expoConfig?.extra?.eas?.projectId;
  const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
  return data || null;
}

// Demande la permission et enregistre le token push Expo de l'appareil sur
// le compte connecté (accounts/{uid}.fcmTokens), utilisé par la Cloud
// Function sendNotification (via le service Push d'Expo, qui gère la
// livraison réelle vers APNs/FCM). On utilise le token Expo plutôt que le
// token natif brut : le token natif iOS (APNs) n'est pas un token FCM valide
// et admin.messaging() le rejette directement.
export async function registerForPushNotificationsAsync(uid: string) {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'default',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') return;

    const token = await currentExpoToken();
    if (!token) return;

    // Un téléphone = le compte connecté : le serveur retire ce token des
    // autres comptes où il traînait (anciennes connexions), sinon le
    // téléphone reçoit leurs notifications et une pastille faussée.
    try {
      await httpsCallable(functions, 'claimPushToken')({ token });
    } catch {
      // Fonction pas encore déployée / réseau : au moins enregistrer ici.
      await updateDoc(doc(db, 'accounts', uid), { fcmTokens: arrayUnion(token) });
    }
  } catch (err) {
    console.error('registerForPushNotificationsAsync failed:', err);
  }
}

// Déconnexion : le téléphone cesse de recevoir les notifications du compte
// quitté. Ne bloque jamais la déconnexion (3 s max).
export async function signOutAndReleasePush() {
  try {
    if (auth.currentUser) {
      const perm = await Notifications.getPermissionsAsync();
      if (perm.status === 'granted') {
        const token = await currentExpoToken();
        if (token) {
          await Promise.race([
            httpsCallable(functions, 'releasePushToken')({ token }),
            new Promise(r => setTimeout(r, 3000)),
          ]);
        }
      }
    }
  } catch {}
  await signOut(auth);
}
