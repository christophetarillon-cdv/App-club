import { createContext, useContext, useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useDancer } from './DancerContext';
import { saveOffline, loadOffline } from '@/lib/offline';

interface PagePermissionsContextType {
  hasPerm: (permKey: string) => boolean;
}

const PagePermissionsContext = createContext<PagePermissionsContextType>({
  hasPerm: () => true,
});

export function PagePermissionsProvider({ children }: { children: React.ReactNode }) {
  const { selectedDancer } = useDancer();
  const [permissions, setPermissions] = useState<Record<string, string[]> | null>(null);

  useEffect(() => {
    // Gardées sur le téléphone : hors ligne, les pages masquées doivent le rester.
    getDoc(doc(db, 'appSettings', 'main'))
      .then(snap => {
        const perms = (snap.data()?.pagePermissions ?? {}) as Record<string, string[]>;
        setPermissions(perms);
        if (!snap.metadata.fromCache) void saveOffline('page_permissions', perms);
      })
      .catch(async () => setPermissions((await loadOffline<Record<string, string[]>>('page_permissions')) ?? {}));
  }, []);

  const dancerRoles: string[] = selectedDancer?.roles ?? [];

  const hasPerm = (permKey: string): boolean => {
    if (permissions === null) return true;
    const allowed = permissions[permKey];
    if (!allowed) return true;
    return dancerRoles.some(r => allowed.includes(r));
  };

  return (
    <PagePermissionsContext.Provider value={{ hasPerm }}>
      {children}
    </PagePermissionsContext.Provider>
  );
}

export const usePagePermissions = () => useContext(PagePermissionsContext);
