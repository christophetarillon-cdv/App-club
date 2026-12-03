'use client';

import { useEffect, useState } from 'react';
import {
  collection, doc, getDoc, getDocs, limit, orderBy, query, updateDoc, where,
  writeBatch, serverTimestamp, arrayRemove, addDoc,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '@/lib/firebase';
import {
  type PaymentMethod, type Installment as InstallmentForm, getMaxInstallments, emptyInstallment, nextInstallment, chequeFields,
} from '@/lib/payment-constants';
import { GENDER_OPTIONS, genderLabel } from '@/lib/gender-constants';
import { useAuth, useIsAdmin, useIsBureau } from '@/contexts/AuthContext';
import { useParams, useRouter } from 'next/navigation';
import type { ProfileFieldsConfig, CustomField, RoleConfig, PersonalDocument } from '@cdv/types';
import { DEFAULT_PROFILE_FIELDS, validateContactFields, formatFirstName, formatLastName } from '@cdv/types';
import { BirthDateSelect } from '@/components/BirthDateSelect';
import DancerAttendanceHistory from './DancerAttendanceHistory';
import DancerPrivateMessages from './DancerPrivateMessages';

const DOC_TYPE_LABELS: Record<string, string> = {
  receipt: 'Reçu de paiement',
  attestation: 'Attestation',
  invoice: 'Facture',
  cancellation: 'Certificat d\'annulation',
  licence: 'Licence FFDanse',
};

const DOC_TYPE_COLORS: Record<string, string> = {
  receipt: 'bg-green-100 text-green-700',
  attestation: 'bg-blue-100 text-blue-700',
  invoice: 'bg-purple-100 text-purple-700',
  cancellation: 'bg-red-100 text-red-700',
  licence: 'bg-amber-100 text-amber-800',
};

function formatDocDate(ts: any): string {
  if (!ts) return '';
  const d = ts.toDate?.() ?? new Date(ts.seconds * 1000);
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function mergeWithDefaults(saved: Partial<ProfileFieldsConfig> | undefined): ProfileFieldsConfig {
  const result = { ...DEFAULT_PROFILE_FIELDS };
  if (saved) {
    for (const key of Object.keys(DEFAULT_PROFILE_FIELDS) as (keyof ProfileFieldsConfig)[]) {
      if (saved[key]) result[key] = { ...DEFAULT_PROFILE_FIELDS[key], ...saved[key] };
    }
  }
  return result;
}

interface Dancer {
  id: string;
  firstName: string;
  lastName: string;
  accountId: string;
  roles: string[];
  isActive: boolean;
  phone?: string;
  street?: string;
  postalCode?: string;
  city?: string;
  birthDate?: any;
  isMinor?: boolean;
  memberNumber?: string;
  emergencyContact?: { name?: string; phone?: string };
  photoUrl?: string;
  gender?: string;
  profession?: string;
  medicalNotes?: string;
  healthCertificate?: boolean;
  licenseFfdanse?: boolean;
  customFields?: Record<string, unknown>;
  googleContactOptOut?: boolean;
}
interface Account {
  id: string;
  email: string;
  displayName: string;
  dancerIds: string[];
  roles?: string[];
  phone?: string;
  emailHistory?: Array<{ email: string; changedAt?: any; changedBy?: string }>;
}
interface Installment { id: string; expectedDate: string; amount: number; status: string; method?: string; chequeNumber?: string; draweeBank?: string; draweeCity?: string; }
interface Entry {
  id: string;
  kind: 'solo' | 'group';
  seasonLabel: string;
  seasonId: string;
  planLabel: string;
  paymentMethod: string;
  totalDue: number;
  totalPaid: number;
  status: string;
  installmentIds: string[];
  installments: Installment[];
  groupDancerNames: string[];
  membershipIds?: string[];
  refundAmount?: number;
  refundMethod?: string;
  refundReference?: string;
}
interface CourseRow {
  registrationId: string;
  registrationStatus: string;
  seasonId: string;
  seasonLabel: string;
  danceStyleLabel: string;
  levelLabel: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  courseName?: string;
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'En attente', approved: 'Approuvé', active: 'Actif',
  rejected: 'Rejeté', cancelled: 'Annulé',
};
const STATUS_COLOR: Record<string, string> = {
  pending: 'bg-orange-100 text-orange-700', approved: 'bg-green-100 text-green-700',
  active: 'bg-green-100 text-green-700', rejected: 'bg-red-100 text-red-700',
  cancelled: 'bg-gray-100 text-gray-500',
};
const REG_STATUS_LABEL: Record<string, string> = {
  active: 'Inscrit', cancelled: 'Annulé', waitlist: 'Liste d\'attente',
};
const REG_STATUS_COLOR: Record<string, string> = {
  active: 'bg-green-100 text-green-700',
  cancelled: 'bg-gray-100 text-gray-500',
  waitlist: 'bg-orange-100 text-orange-700',
};
const METHOD_LABEL: Record<string, string> = {
  cheque: 'Chèque', transfer: 'Virement', cash: 'Espèces', online: 'En ligne',
};
const DAY_LABEL = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

function formatDate(ts: any): string {
  if (!ts) return '';
  try {
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return d.toLocaleDateString('fr-FR');
  } catch { return ''; }
}

function DisabledBadge() {
  return (
    <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-400 font-medium">
      Champ désactivé
    </span>
  );
}

function InfoRow({ label, value, disabled }: { label: string; value?: string | null; disabled?: boolean }) {
  if (!value && !disabled) return null;
  if (!value) return null;
  return (
    <div>
      <p className="text-xs text-gray-400 flex items-center gap-1">
        {label}{disabled && <DisabledBadge />}
      </p>
      <p className="text-sm text-gray-800">{value}</p>
    </div>
  );
}

const INPUT = 'w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40';

function EditField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-xs text-gray-400 block mb-1">{label}</label>
      {children}
    </div>
  );
}

interface PendingInfo {
  firstName: string;
  lastName: string;
  phone: string;
  birthDate: string; // yyyy-mm-dd
  gender: string;
  street: string;
  postalCode: string;
  city: string;
  profession: string;
  medicalNotes: string;
  memberNumber: string;
  isMinor: boolean;
  healthCertificate: boolean;
  licenseFfdanse: boolean;
  emergencyContactName: string;
  emergencyContactPhone: string;
  googleContactOptOut: boolean;
}

function dancerToPendingInfo(d: Dancer): PendingInfo {
  let birthDate = '';
  if (d.birthDate) {
    try {
      const dt = d.birthDate.toDate ? d.birthDate.toDate() : new Date(d.birthDate);
      birthDate = dt.toISOString().slice(0, 10);
    } catch { /* ignore */ }
  }
  return {
    firstName: d.firstName ?? '',
    lastName: d.lastName ?? '',
    phone: d.phone ?? '',
    birthDate,
    gender: d.gender ?? '',
    street: d.street ?? '',
    postalCode: d.postalCode ?? '',
    city: d.city ?? '',
    profession: d.profession ?? '',
    medicalNotes: d.medicalNotes ?? '',
    memberNumber: d.memberNumber ?? '',
    isMinor: d.isMinor ?? false,
    healthCertificate: d.healthCertificate ?? false,
    licenseFfdanse: d.licenseFfdanse ?? false,
    emergencyContactName: d.emergencyContact?.name ?? '',
    emergencyContactPhone: d.emergencyContact?.phone ?? '',
    googleContactOptOut: d.googleContactOptOut ?? false,
  };
}

export default function DancerDetailPage() {
  const { dancerId } = useParams<{ dancerId: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = useIsAdmin();
  const isBureau = useIsBureau();
  const [dancer, setDancer] = useState<Dancer | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [courses, setCourses] = useState<CourseRow[]>([]);
  const [documents, setDocuments] = useState<PersonalDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [fieldConfig, setFieldConfig] = useState<ProfileFieldsConfig>(DEFAULT_PROFILE_FIELDS);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [editingRoles, setEditingRoles] = useState(false);
  const [pendingRoles, setPendingRoles] = useState<string[]>([]);
  const [pendingActive, setPendingActive] = useState(true);
  const [savingRoles, setSavingRoles] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const [reattachEmail, setReattachEmail] = useState('');
  const [reattachTarget, setReattachTarget] = useState<
    { id: string; email: string; displayName: string; dancerNames: string[] } | null
  >(null);
  const [reattachSearching, setReattachSearching] = useState(false);
  const [reattaching, setReattaching] = useState(false);
  const [reattachError, setReattachError] = useState('');
  const [attachRequestSent, setAttachRequestSent] = useState(false);
  const [pendingAttach, setPendingAttach] = useState<
    { id: string; targetAccountEmail: string; status: string } | null
  >(null);
  const [detachError, setDetachError] = useState('');
  const [allRoles, setAllRoles] = useState<RoleConfig[]>([]);

  const [editingInfo, setEditingInfo] = useState(false);
  const [pendingInfo, setPendingInfo] = useState<PendingInfo | null>(null);
  const [savingInfo, setSavingInfo] = useState(false);
  const [infoError, setInfoError] = useState('');

  const [resetPasswordMode, setResetPasswordMode] = useState<'auto' | 'manual' | null>(null);
  const [manualPassword, setManualPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [resettingPassword, setResettingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState<{ message: string; tempPassword?: string } | null>(null);

  const [editingEmail, setEditingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [updatingEmail, setUpdatingEmail] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);

  const [editingCustom, setEditingCustom] = useState(false);
  const [pendingCustom, setPendingCustom] = useState<Record<string, unknown>>({});
  const [savingCustom, setSavingCustom] = useState(false);

  const [cancelingEntryId, setCancelingEntryId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [refundChoice, setRefundChoice] = useState<'none' | 'partial' | 'full'>('none');
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundMethod, setRefundMethod] = useState<'cheque' | 'transfer' | 'cash'>('transfer');
  const [refundReference, setRefundReference] = useState('');
  const [cancelSaving, setCancelSaving] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelConfirmText, setCancelConfirmText] = useState('');

  const [deletingEntryId, setDeletingEntryId] = useState<string | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [activeSeason, setActiveSeason] = useState<{ id: string; label: string } | null>(null);
  const [grantingFree, setGrantingFree] = useState(false);
  const [grantFreeError, setGrantFreeError] = useState<string | null>(null);

  const [sendingQr, setSendingQr] = useState(false);
  const [qrResult, setQrResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [completingEntryId, setCompletingEntryId] = useState<string | null>(null);
  const [completeInstallments, setCompleteInstallments] = useState<InstallmentForm[]>([emptyInstallment()]);
  const [completeSaving, setCompleteSaving] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  const handleSaveInfo = async () => {
    if (!dancerId || !pendingInfo) return;
    const firstName = formatFirstName(pendingInfo.firstName);
    const lastName = formatLastName(pendingInfo.lastName);
    if (!firstName || !lastName) {
      setInfoError('Le nom et le prénom sont obligatoires.');
      return;
    }
    // Même règle que l'app mobile (packages/types) : une saisie refusée d'un
    // côté ne doit pas passer de l'autre.
    const formatErrors = validateContactFields({
      phone: pendingInfo.phone,
      postalCode: pendingInfo.postalCode,
      emergencyPhone: pendingInfo.emergencyContactPhone,
    });
    if (formatErrors.length > 0) {
      setInfoError(formatErrors.join(' '));
      return;
    }
    setInfoError('');
    setSavingInfo(true);
    try {
      console.log('Saving with licenseFfdanse:', pendingInfo.licenseFfdanse);
      await updateDoc(doc(db, 'dancers', dancerId), {
        firstName,
        lastName,
        firstNameLower: firstName.toLowerCase(),
        lastNameLower: lastName.toLowerCase(),
        phone: pendingInfo.phone || null,
        birthDate: pendingInfo.birthDate ? new Date(pendingInfo.birthDate + 'T00:00:00') : null,
        gender: pendingInfo.gender || null,
        street: pendingInfo.street || null,
        postalCode: pendingInfo.postalCode || null,
        city: pendingInfo.city || null,
        profession: pendingInfo.profession || null,
        medicalNotes: pendingInfo.medicalNotes || null,
        memberNumber: pendingInfo.memberNumber || null,
        isMinor: pendingInfo.isMinor,
        healthCertificate: pendingInfo.healthCertificate,
        licenseFfdanse: pendingInfo.licenseFfdanse,
        googleContactOptOut: pendingInfo.googleContactOptOut,
        emergencyContact: (pendingInfo.emergencyContactName || pendingInfo.emergencyContactPhone)
          ? { name: pendingInfo.emergencyContactName, phone: pendingInfo.emergencyContactPhone }
          : null,
      });
      setDancer(prev => prev ? {
        ...prev,
        firstName,
        lastName,
        phone: pendingInfo.phone || undefined,
        birthDate: pendingInfo.birthDate ? new Date(pendingInfo.birthDate + 'T00:00:00') : undefined,
        gender: pendingInfo.gender || undefined,
        street: pendingInfo.street || undefined,
        postalCode: pendingInfo.postalCode || undefined,
        city: pendingInfo.city || undefined,
        profession: pendingInfo.profession || undefined,
        medicalNotes: pendingInfo.medicalNotes || undefined,
        memberNumber: pendingInfo.memberNumber || undefined,
        isMinor: pendingInfo.isMinor,
        healthCertificate: pendingInfo.healthCertificate,
        licenseFfdanse: pendingInfo.licenseFfdanse,
        googleContactOptOut: pendingInfo.googleContactOptOut,
        emergencyContact: (pendingInfo.emergencyContactName || pendingInfo.emergencyContactPhone)
          ? { name: pendingInfo.emergencyContactName, phone: pendingInfo.emergencyContactPhone }
          : undefined,
      } : prev);
      setEditingInfo(false);
    } finally {
      setSavingInfo(false);
    }
  };

  const handleSaveCustom = async () => {
    if (!dancerId) return;
    setSavingCustom(true);
    try {
      await updateDoc(doc(db, 'dancers', dancerId), { customFields: pendingCustom });
      setDancer(prev => prev ? { ...prev, customFields: pendingCustom } : prev);
      setEditingCustom(false);
    } finally {
      setSavingCustom(false);
    }
  };

  const handleResetPassword = async () => {
    if (!account?.id) return;
    setPasswordError('');
    setPasswordSuccess(null);

    const password = resetPasswordMode === 'manual' ? manualPassword?.trim() : undefined;
    if (resetPasswordMode === 'manual' && !password) {
      setPasswordError('Veuillez entrer un mot de passe');
      return;
    }
    if (resetPasswordMode === 'manual' && password!.length < 6) {
      setPasswordError('Le mot de passe doit faire au moins 6 caractères');
      return;
    }

    setResettingPassword(true);
    try {
      const adminResetPassword = httpsCallable<{ userId: string; newPassword?: string }, any>(
        functions,
        'adminResetPassword',
      );
      const result = await adminResetPassword({ userId: account.id, newPassword: password });
      setPasswordSuccess({
        message: `Mot de passe réinitialisé pour ${account.email}. L'utilisateur devra le changer à sa prochaine connexion.`,
        tempPassword: result.data.tempPassword,
      });
      setResetPasswordMode(null);
      setManualPassword('');
      setShowPassword(false);
    } catch (err: any) {
      console.log('Password reset error:', err);
      const errorMessage = err?.message || err?.details || (typeof err === 'string' ? err : 'Erreur lors de la réinitialisation du mot de passe');
      setPasswordError(errorMessage);
    } finally {
      setResettingPassword(false);
    }
  };

  const handleUpdateEmail = async () => {
    if (!account?.id) return;
    setEmailError('');
    setEmailSuccess(null);

    const email = newEmail.trim();
    if (!email) {
      setEmailError('Veuillez entrer un email');
      return;
    }
    if (!email.includes('@')) {
      setEmailError('Email invalide');
      return;
    }

    setUpdatingEmail(true);
    try {
      const updateAccountEmail = httpsCallable<{ accountId: string; newEmail: string }, any>(
        functions,
        'updateAccountEmail',
      );
      const result = await updateAccountEmail({ accountId: account.id, newEmail: email });
      setEmailSuccess(`Email changé de ${result.data.oldEmail} à ${result.data.newEmail}`);
      setAccount(prev => prev ? { ...prev, email: result.data.newEmail } : prev);
      setEditingEmail(false);
      setNewEmail('');
    } catch (err: any) {
      console.log('Email update error:', err);
      const errorMessage = err?.message || err?.details || (typeof err === 'string' ? err : 'Erreur lors du changement d\'email');
      setEmailError(errorMessage);
    } finally {
      setUpdatingEmail(false);
    }
  };

  const handleSaveRoles = async () => {
    if (!dancerId || !dancer) return;
    setSavingRoles(true);
    await updateDoc(doc(db, 'dancers', dancerId), { roles: pendingRoles, isActive: pendingActive });

    // Sync account.roles: admin/bureau/pointage depuis le dancer vers le compte
    if (dancer.accountId) {
      const ACCOUNT_ROLES = ['admin', 'bureau', 'pointage'];
      const newAccountRoles = pendingRoles.filter(r => ACCOUNT_ROLES.includes(r));
      // On ne retire pas les rôles compte si un autre dancer du même compte les possède
      const currentAccountRoles: string[] = account?.roles ?? [];
      const merged = [...new Set([
        ...currentAccountRoles.filter(r => !ACCOUNT_ROLES.includes(r)), // autres rôles intacts
        ...newAccountRoles,
      ])];
      await updateDoc(doc(db, 'accounts', dancer.accountId), { roles: merged });
    }

    setDancer(prev => prev ? { ...prev, roles: pendingRoles, isActive: pendingActive } : prev);
    setSavingRoles(false);
    setEditingRoles(false);
  };

  // Détache le danseur de son compte sans rien supprimer : la fiche et tout
  // l'historique (présences, cotisations, documents) restent en base pour la
  // comptabilité. Le danseur disparait simplement du compte — l'app mobile
  // liste les danseurs par accountId, la disparition y est donc immédiate.
  // Dernière demande de rattachement pour ce danseur : permet d'afficher
  // "en attente de la réponse du titulaire", ou le refus le cas échéant.
  useEffect(() => {
    if (!dancerId) return;
    getDocs(query(collection(db, 'dancerAttachRequests'), where('dancerId', '==', dancerId)))
      .then(snap => {
        const rows = snap.docs.map(d => ({
          id: d.id,
          targetAccountEmail: d.data().targetAccountEmail ?? '',
          status: d.data().status ?? '',
          requestedAt: d.data().requestedAt?.seconds ?? 0,
        }));
        rows.sort((a, b) => b.requestedAt - a.requestedAt);
        setPendingAttach(rows[0] ?? null);
      })
      .catch(e => console.error('attach request load failed', e));
  }, [dancerId, attachRequestSent]);

  // Rattachement : l'administration propose, le titulaire du compte cible
  // accepte ou refuse depuis l'app. Rien n'est modifié sur la fiche ici — le
  // rattachement effectif est réalisé par une Cloud Function à l'acceptation.
  const handleSearchAccount = async () => {
    const email = reattachEmail.trim();
    if (!email || reattachSearching) return;
    setReattachSearching(true);
    setReattachError('');
    setReattachTarget(null);
    try {
      // Les e-mails ne sont pas normalisés en base : on interroge la saisie et
      // sa version en minuscules (même approche que la recherche par e-mail).
      const variants = [...new Set([email, email.toLowerCase()])];
      const snaps = await Promise.all(
        variants.map(e => getDocs(query(collection(db, 'accounts'), where('email', '==', e)))),
      );
      const found = snaps.flatMap(s => s.docs)[0];
      if (!found) {
        setReattachError("Aucun compte ne correspond à cette adresse.");
        return;
      }
      if (found.data().isDeleted === true) {
        setReattachError("Ce compte a été supprimé, il ne peut pas accueillir de danseur.");
        return;
      }
      // Les danseurs déjà présents sont affichés pour éviter un rattachement
      // au mauvais foyer — l'erreur serait invisible ensuite.
      const ids: string[] = found.data().dancerIds ?? [];
      const dancerSnaps = await Promise.all(ids.map(id => getDoc(doc(db, 'dancers', id))));
      setReattachTarget({
        id: found.id,
        email: found.data().email ?? '',
        displayName: found.data().displayName ?? '',
        dancerNames: dancerSnaps
          .filter(s => s.exists())
          .map(s => `${s.data()?.firstName ?? ''} ${s.data()?.lastName ?? ''}`.trim()),
      });
    } catch (error) {
      console.error('account search failed', error);
      setReattachError("La recherche a échoué. Vérifiez votre connexion et réessayez.");
    } finally {
      setReattachSearching(false);
    }
  };

  const handleRequestAttach = async () => {
    if (!dancerId || !dancer || !reattachTarget || reattaching) return;
    if (!confirm(
      `Proposer le rattachement de ${dancer.firstName} ${dancer.lastName} au compte ${reattachTarget.email} ?\n\n` +
      `Le titulaire devra accepter depuis son application. Rien n'est modifié tant qu'il n'a pas répondu.`
    )) return;

    setReattaching(true);
    setReattachError('');
    try {
      await addDoc(collection(db, 'dancerAttachRequests'), {
        dancerId,
        dancerName: `${dancer.firstName} ${dancer.lastName}`.trim(),
        targetAccountId: reattachTarget.id,
        targetAccountEmail: reattachTarget.email,
        status: 'pending',
        requestedAt: serverTimestamp(),
      });
      setAttachRequestSent(true);
      setReattachTarget(null);
      setReattachEmail('');
    } catch (error) {
      console.error('attach request failed', error);
      setReattachError("L'envoi de la demande a échoué. Vérifiez votre connexion et réessayez.");
    } finally {
      setReattaching(false);
    }
  };

  const handleDetach = async () => {
    if (!dancerId || !dancer || !dancer.accountId || detaching) return;
    if ((account?.dancerIds?.length ?? 0) <= 1) {
      setDetachError("Impossible : c'est le seul danseur du compte, celui-ci n'aurait plus aucun danseur.");
      return;
    }
    if (!confirm(
      `Détacher ${dancer.firstName} ${dancer.lastName} du compte ${account?.email ?? ''} ?\n\n` +
      `La fiche et tout son historique sont conservés. Le danseur n'apparaitra plus sur ce compte.`
    )) return;

    setDetaching(true);
    setDetachError('');
    const previousAccountId = dancer.accountId;
    try {
      // writeBatch : les deux documents doivent bouger ensemble, sinon le
      // compte resterait incohérent (dancerIds vidé mais accountId encore
      // renseigné, ou l'inverse).
      const batch = writeBatch(db);
      batch.update(doc(db, 'accounts', previousAccountId), {
        dancerIds: arrayRemove(dancerId),
      });
      batch.update(doc(db, 'dancers', dancerId), {
        accountId: '',
        detachedAt: serverTimestamp(),
        detachedFromAccountId: previousAccountId,
      });
      await batch.commit();
      setDancer(prev => prev ? { ...prev, accountId: '' } : prev);
      setAccount(null);
    } catch (error) {
      console.error('detach dancer failed', error);
      setDetachError("Le détachement a échoué. Vérifiez votre connexion et réessayez.");
    } finally {
      setDetaching(false);
    }
  };

  const openCancelPanel = (entryId: string) => {
    setCancelingEntryId(entryId);
    setCancelReason('');
    setRefundChoice('none');
    setRefundAmountInput('');
    setRefundMethod('transfer');
    setRefundReference('');
    setCancelConfirmText('');
    setCancelError(null);
  };

  const handleCancelMembership = async (entry: Entry) => {
    if (!user || !account) return;
    if (cancelConfirmText.trim().toUpperCase() !== 'ANNULER') return;
    if (!cancelReason.trim()) { setCancelError('Le motif est obligatoire.'); return; }

    const refundCents = refundChoice === 'full'
      ? entry.totalPaid
      : refundChoice === 'partial'
      ? Math.round(parseFloat(refundAmountInput.replace(',', '.') || '0') * 100)
      : 0;

    if (refundChoice === 'partial' && (isNaN(refundCents) || refundCents <= 0 || refundCents > entry.totalPaid)) {
      setCancelError('Montant de remboursement invalide.');
      return;
    }

    setCancelSaving(true);
    setCancelError(null);
    try {
      const batch = writeBatch(db);

      batch.update(doc(db, entry.kind === 'group' ? 'paymentGroups' : 'memberships', entry.id), {
        paymentPlanStatus: 'cancelled',
        totalDue: entry.totalPaid,
        cancelledAt: serverTimestamp(),
        cancelledBy: user.uid,
        cancellationReason: cancelReason.trim(),
        updatedAt: serverTimestamp(),
        ...(refundCents > 0 ? {
          refundAmount: refundCents,
          refundMethod,
          ...(refundReference.trim() ? { refundReference: refundReference.trim() } : {}),
        } : {}),
      });

      for (const inst of entry.installments) {
        if (inst.status !== 'pending') continue;
        batch.update(doc(db, 'paymentInstallments', inst.id), { status: 'cancelled' });
      }

      // L'annulation d'un plan de groupe ne touchait que le doc paymentGroups —
      // les memberships individuelles des danseurs du groupe restaient
      // "approved" avec leur totalDue d'origine, faussant tout calcul qui les
      // lit directement (ex: CA attendu par formule tarifaire sur le tableau
      // de bord finances). On propage le statut à chaque membership du groupe.
      if (entry.kind === 'group' && entry.membershipIds) {
        for (const mid of entry.membershipIds) {
          batch.update(doc(db, 'memberships', mid), {
            paymentPlanStatus: 'cancelled',
            cancelledAt: serverTimestamp(),
            cancelledBy: user.uid,
            cancellationReason: cancelReason.trim(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const registrationsToCancel = courses.filter(c =>
        c.seasonId === entry.seasonId && c.registrationStatus !== 'cancelled'
      );
      for (const reg of registrationsToCancel) {
        batch.update(doc(db, 'registrations', reg.registrationId), { status: 'cancelled' });
      }

      await batch.commit();

      setEntries(prev => prev.map(e => e.id === entry.id ? {
        ...e,
        status: 'cancelled',
        totalDue: entry.totalPaid,
        installments: e.installments.map(i => i.status === 'pending' ? { ...i, status: 'cancelled' } : i),
      } : e));
      setCourses(prev => prev.map(c =>
        c.seasonId === entry.seasonId && c.registrationStatus !== 'cancelled'
          ? { ...c, registrationStatus: 'cancelled' }
          : c
      ));
      setCancelingEntryId(null);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Erreur lors de l\'annulation.');
    } finally {
      setCancelSaving(false);
    }
  };

  const openDeletePanel = (entryId: string) => {
    setDeletingEntryId(entryId);
    setDeleteConfirmText('');
    setDeleteError(null);
  };

  // Suppression complète (pas une simple annulation) — réservée aux plans
  // rejetés/annulés/en attente sans aucun encaissement, pour purger un doublon créé par
  // erreur (ex: plan rejeté puis refait) qui sinon reste visible partout
  // (recherche danseurs, etc.) sans plus avoir aucune utilité. Un plan avec
  // de l'argent déjà reçu doit passer par "Annuler l'adhésion" pour garder
  // une trace comptable.
  const handleDeleteMembership = async (entry: Entry) => {
    if (!isAdmin) return;
    if (deleteConfirmText.trim().toUpperCase() !== 'SUPPRIMER') return;

    setDeleteSaving(true);
    setDeleteError(null);
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, entry.kind === 'group' ? 'paymentGroups' : 'memberships', entry.id));
      for (const instId of entry.installmentIds) {
        batch.delete(doc(db, 'paymentInstallments', instId));
      }
      if (entry.kind === 'group' && entry.membershipIds) {
        for (const mid of entry.membershipIds) {
          batch.delete(doc(db, 'memberships', mid));
        }
      }
      await batch.commit();

      setEntries(prev => prev.filter(e => e.id !== entry.id));
      setDeletingEntryId(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Erreur lors de la suppression.');
    } finally {
      setDeleteSaving(false);
    }
  };

  // Cotisation à 0€ directement approuvée — pour un bureau/admin/bénévole
  // (ou tout autre cas décidé par l'admin), sans passer par le formulaire
  // d'échéancier qui n'accepte pas de montant nul. Une fois créée c'est une
  // adhésion normale : elle apparaît dans le trombinoscope, et peut être
  // annulée plus tard dans la saison via le bouton "Annuler l'adhésion"
  // ci-dessous comme n'importe quelle autre cotisation.
  const handleGrantFreeMembership = async () => {
    if (!dancer || !account || !activeSeason) return;
    setGrantingFree(true);
    setGrantFreeError(null);
    try {
      const ref = await addDoc(collection(db, 'memberships'), {
        userId: account.id,
        dancerId: dancer.id,
        seasonId: activeSeason.id,
        totalDue: 0,
        totalPaid: 0,
        paymentMethod: 'exempt',
        paymentPlanStatus: 'approved',
        installmentIds: [],
        status: 'active',
        payerEmail: account.email ?? '',
        payerName: account.displayName ?? '',
        dancerName: `${dancer.firstName} ${dancer.lastName}`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setEntries(prev => [{
        id: ref.id, kind: 'solo',
        seasonId: activeSeason.id, seasonLabel: activeSeason.label,
        planLabel: 'Exempté(e) de cotisation', paymentMethod: 'exempt',
        totalDue: 0, totalPaid: 0, status: 'approved',
        installmentIds: [], installments: [], groupDancerNames: [],
      }, ...prev]);
    } catch (err) {
      setGrantFreeError(err instanceof Error ? err.message : 'Erreur lors de la validation.');
    } finally {
      setGrantingFree(false);
    }
  };

  // ── Compléter l'échéancier d'un plan commencé par le danseur ────────────
  // Le danseur a choisi son forfait/mode de paiement (memberships/paymentGroups
  // créé en 'pending', installmentIds vide) mais n'a jamais validé le dernier
  // écran des dates. Plutôt que de le laisser bloqué (ou de tout annuler),
  // l'admin peut saisir l'échéancier à sa place — le plan suit ensuite
  // exactement le même chemin qu'une demande soumise normalement (visible et
  // approuvable depuis "Plans de paiement", cf. notifyNewPaymentPlan / la
  // page de la liste des plans en attente).
  const openCompletePanel = (entryId: string) => {
    setCompletingEntryId(entryId);
    setCompleteInstallments([emptyInstallment()]);
    setCompleteError(null);
  };

  const handleCompleteInstallments = async (entry: Entry) => {
    if (!account) return;
    const method = entry.paymentMethod as PaymentMethod;
    const maxInst = getMaxInstallments(method, true);
    if (completeInstallments.length > maxInst) {
      setCompleteError(`Maximum ${maxInst} versement${maxInst > 1 ? 's' : ''} pour ce mode de paiement.`);
      return;
    }
    for (const i of completeInstallments) {
      if (!i.expectedDate || !i.amount || parseFloat(i.amount) <= 0) {
        setCompleteError('Tous les versements doivent avoir une date et un montant valide.');
        return;
      }
    }
    const totalCents = completeInstallments.reduce((sum, i) => sum + Math.round(parseFloat(i.amount) * 100), 0);
    if (totalCents !== entry.totalDue) {
      setCompleteError(`Le total des versements (${(totalCents / 100).toFixed(2)} €) doit être égal au montant dû (${(entry.totalDue / 100).toFixed(2)} €).`);
      return;
    }

    setCompleteSaving(true);
    setCompleteError(null);
    try {
      const batch = writeBatch(db);
      const installmentRefs = completeInstallments.map(() => doc(collection(db, 'paymentInstallments')));
      const installmentIds = installmentRefs.map(r => r.id);

      for (let i = 0; i < completeInstallments.length; i++) {
        const inst = completeInstallments[i]!;
        batch.set(installmentRefs[i]!, {
          ...(entry.kind === 'group' ? { paymentGroupId: entry.id } : { membershipId: entry.id }),
          userId: account.id,
          amount: Math.round(parseFloat(inst.amount) * 100),
          method,
          expectedDate: inst.expectedDate,
          status: 'pending',
          ...chequeFields(method, inst),
        });
      }

      batch.update(doc(db, entry.kind === 'group' ? 'paymentGroups' : 'memberships', entry.id), {
        installmentIds,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
      setEntries(prev => prev.map(e => e.id === entry.id ? { ...e, installmentIds } : e));
      setCompletingEntryId(null);
    } catch (err) {
      setCompleteError(err instanceof Error ? err.message : 'Erreur lors de l\'enregistrement.');
    } finally {
      setCompleteSaving(false);
    }
  };

  const handleSendQrCode = async () => {
    if (!dancer) return;
    setSendingQr(true);
    setQrResult(null);
    try {
      const send = httpsCallable<{ dancerId: string }, { success: boolean; email: string }>(functions, 'sendDancerQrCode');
      const res = await send({ dancerId: dancer.id });
      setQrResult({ ok: true, message: `QR code envoyé à ${res.data.email}.` });
    } catch (err) {
      setQrResult({ ok: false, message: err instanceof Error ? err.message : 'Échec de l\'envoi.' });
    } finally {
      setSendingQr(false);
    }
  };

  useEffect(() => {
    if (!dancerId) return;
    (async () => {
      setLoading(true);
      try {
        const [dancerSnap, settingsSnap, rolesSnap] = await Promise.all([
          getDoc(doc(db, 'dancers', dancerId)),
          getDoc(doc(db, 'appSettings', 'main')),
          getDocs(query(collection(db, 'roles'), orderBy('displayOrder'))),
        ]);
        setAllRoles(rolesSnap.docs.map(d => ({ id: d.id, ...d.data() } as RoleConfig)));
        if (settingsSnap.exists()) setFieldConfig(mergeWithDefaults(settingsSnap.data().profileFields));

        // Charge les champs custom
        const schemaSnap = await getDocs(
          query(collection(db, 'profileSchemas'), where('isActive', '==', true), limit(1))
        );
        if (!schemaSnap.empty) {
          const sid = schemaSnap.docs[0].id;
          const cfSnap = await getDocs(
            query(collection(db, 'profileSchemas', sid, 'fields'), orderBy('displayOrder'))
          );
          setCustomFields(cfSnap.docs.map(d => ({ id: d.id, ...d.data() } as CustomField)));
        }
        if (!dancerSnap.exists()) return;
        const d = dancerSnap.data();
        const dancerData: Dancer = {
          id: dancerSnap.id,
          firstName: d.firstName ?? '',
          lastName: d.lastName ?? '',
          accountId: d.accountId ?? '',
          roles: d.roles ?? [],
          isActive: d.isActive !== false,
          phone: d.phone,
          street: d.street,
          postalCode: d.postalCode,
          city: d.city,
          birthDate: d.birthDate,
          isMinor: d.isMinor,
          memberNumber: d.memberNumber,
          emergencyContact: d.emergencyContact,
          photoUrl: d.photoUrl,
          gender: d.gender,
          profession: d.profession,
          medicalNotes: d.medicalNotes,
          healthCertificate: d.healthCertificate,
          licenseFfdanse: d.licenseFfdanse,
          customFields: d.customFields,
        };
        setDancer(dancerData);

        // accountId peut être vide sur un danseur détaché de son compte :
        // doc(db, 'accounts', '') léverait une erreur de chemin invalide.
        const accountSnap = dancerData.accountId
          ? await getDoc(doc(db, 'accounts', dancerData.accountId))
          : null;
        const accountData: Account | null = accountSnap?.exists() ? {
          id: accountSnap.id,
          email: accountSnap.data().email ?? '',
          displayName: accountSnap.data().displayName ?? '',
          dancerIds: accountSnap.data().dancerIds ?? [],
          phone: accountSnap.data().phone,
        } : null;
        setAccount(accountData);

        const [membershipSnap, membershipByDancerSnap, groupSnap, seasonSnap, planSnap, allDancerSnap, regSnap, styleSnap, levelSnap, docsSnap, docsByDancerSnap] = await Promise.all([
          getDocs(query(collection(db, 'memberships'), where('userId', '==', dancerData.accountId))),
          // Un plan peut avoir été créé sous un autre compte payeur (ex: le danseur a été
          // rattaché à un autre compte depuis, ou un proche a payé pour lui) — sans cette
          // requête complémentaire par dancerId, ce plan resterait invisible ici.
          getDocs(query(collection(db, 'memberships'), where('dancerId', '==', dancerId))),
          getDocs(query(collection(db, 'paymentGroups'), where('userId', '==', dancerData.accountId))),
          getDocs(collection(db, 'seasons')),
          getDocs(collection(db, 'pricingPlans')),
          getDocs(collection(db, 'dancers')),
          getDocs(query(collection(db, 'registrations'), where('userId', '==', dancerData.accountId))),
          getDocs(collection(db, 'danceStyles')),
          getDocs(collection(db, 'levels')),
          getDocs(query(collection(db, 'documents'), where('userId', '==', dancerData.accountId), orderBy('generatedAt', 'desc'))),
          // Document généré sous un autre compte payeur (danseur rattaché
          // ailleurs depuis, ou payé par un proche) : invisible par userId seul.
          getDocs(query(collection(db, 'documents'), where('dancerId', '==', dancerId))),
        ]);

        // Ne garder que les documents de CE danseur : la requête par compte
        // ramène aussi ceux des autres danseurs du compte (ex : conjoint),
        // qui apparaissaient à tort sur cette fiche.
        const docById = new Map<string, PersonalDocument>();
        [...docsSnap.docs, ...docsByDancerSnap.docs].forEach(d => {
          const data = d.data();
          const belongs = data.dancerId
            ? data.dancerId === dancerId
            : accountData?.dancerIds?.[0] === dancerId;
          if (belongs) docById.set(d.id, { id: d.id, ...data } as PersonalDocument);
        });
        setDocuments(
          [...docById.values()].sort(
            (a: any, b: any) => (b.generatedAt?.seconds ?? 0) - (a.generatedAt?.seconds ?? 0),
          ),
        );

        const seasonLabelMap = new Map<string, string>();
        seasonSnap.docs.forEach(s => seasonLabelMap.set(s.id, s.data().label ?? s.id));

        const activeSeasonDoc = seasonSnap.docs.find(s => s.data().isActive === true);
        setActiveSeason(activeSeasonDoc ? { id: activeSeasonDoc.id, label: activeSeasonDoc.data().label ?? activeSeasonDoc.id } : null);

        const planLabelMap = new Map<string, string>();
        planSnap.docs.forEach(p => planLabelMap.set(p.id, p.data().label ?? p.data().name ?? ''));

        const dancerNameMap = new Map<string, string>();
        allDancerSnap.docs.forEach(d => {
          dancerNameMap.set(d.id, `${d.data().firstName ?? ''} ${d.data().lastName ?? ''}`.trim());
        });

        const styleLabelMap = new Map<string, string>();
        styleSnap.docs.forEach(d => styleLabelMap.set(d.id, d.data().name ?? d.data().label ?? ''));

        const levelLabelMap = new Map<string, string>();
        levelSnap.docs.forEach(d => levelLabelMap.set(d.id, d.data().name ?? d.data().label ?? ''));

        // Fusion des deux requêtes (par compte + par danseur), dédupliquée par id de doc
        const membershipById = new Map<string, any>();
        membershipSnap.docs.forEach(d => membershipById.set(d.id, { id: d.id, ...d.data() }));
        membershipByDancerSnap.docs.forEach(d => membershipById.set(d.id, { id: d.id, ...d.data() }));

        const isThisDancer = (m: any): boolean => {
          if (m.dancerId) return m.dancerId === dancerId;
          return accountData?.dancerIds?.[0] === dancerId;
        };

        // ── Cotisations ────────────────────────────────────────────────
        const allEntries: Entry[] = [];

        membershipById.forEach(m => {
          if (m.paymentGroupId) return;
          if (!isThisDancer(m)) return;
          allEntries.push({
            id: m.id, kind: 'solo',
            seasonId: m.seasonId ?? '',
            seasonLabel: seasonLabelMap.get(m.seasonId) ?? m.seasonId,
            planLabel: planLabelMap.get(m.pricingPlanId) ?? '',
            paymentMethod: m.paymentMethod ?? '',
            totalDue: m.totalDue ?? 0, totalPaid: m.totalPaid ?? 0,
            status: m.paymentPlanStatus ?? '',
            installmentIds: m.installmentIds ?? [], installments: [], groupDancerNames: [],
            refundAmount: m.refundAmount, refundMethod: m.refundMethod, refundReference: m.refundReference,
          });
        });

        // Groupes trouvés via la requête par compte, + ceux référencés par une
        // adhésion de ce danseur mais payés par un autre compte (non couverts ci-dessus)
        const groupById = new Map<string, any>();
        groupSnap.docs.forEach(d => groupById.set(d.id, { id: d.id, ...d.data() }));
        const missingGroupIds = [...new Set(
          [...membershipById.values()]
            .map(m => m.paymentGroupId as string | undefined)
            .filter((gid): gid is string => !!gid && !groupById.has(gid))
        )];
        const extraGroupSnaps = await Promise.all(missingGroupIds.map(gid => getDoc(doc(db, 'paymentGroups', gid))));
        extraGroupSnaps.forEach(s => { if (s.exists()) groupById.set(s.id, { id: s.id, ...s.data() }); });

        for (const g of groupById.values()) {
          const membershipIds: string[] = g.membershipIds ?? [];
          const myMembership = membershipIds.map(id => membershipById.get(id)).filter(Boolean).find(m => isThisDancer(m));
          if (!myMembership) continue;
          const otherDancerNames = (accountData?.dancerIds ?? [])
            .filter(id => id !== dancerId)
            .map(id => dancerNameMap.get(id) ?? '').filter(Boolean);
          allEntries.push({
            id: g.id, kind: 'group',
            seasonId: g.seasonId ?? '',
            seasonLabel: seasonLabelMap.get(g.seasonId) ?? g.seasonId,
            planLabel: planLabelMap.get(myMembership.pricingPlanId) ?? '',
            paymentMethod: g.paymentMethod ?? '',
            totalDue: g.totalDue ?? 0, totalPaid: g.totalPaid ?? 0,
            status: g.paymentPlanStatus ?? '',
            installmentIds: g.installmentIds ?? [], installments: [],
            groupDancerNames: otherDancerNames,
            membershipIds,
            refundAmount: g.refundAmount, refundMethod: g.refundMethod, refundReference: g.refundReference,
          });
        }

        allEntries.sort((a, b) => b.seasonId.localeCompare(a.seasonId));

        await Promise.all(allEntries.map(async entry => {
          if (entry.installmentIds.length === 0) return;
          const insts = await Promise.all(
            entry.installmentIds.map(async id => {
              const snap = await getDoc(doc(db, 'paymentInstallments', id));
              if (!snap.exists()) return null;
              const sd = snap.data();
              return { id, expectedDate: sd.expectedDate ?? '', amount: sd.amount ?? 0, status: sd.status ?? 'pending', method: sd.method ?? undefined, chequeNumber: sd.chequeNumber ?? undefined, draweeBank: sd.draweeBank ?? undefined, draweeCity: sd.draweeCity ?? undefined };
            })
          );
          entry.installments = insts.filter(Boolean) as Installment[];
        }));

        setEntries(allEntries);

        // ── Inscriptions ───────────────────────────────────────────────
        const uniqueCourseIds = [...new Set(regSnap.docs.map(d => d.data().courseId).filter(Boolean))];
        const courseSnaps = await Promise.all(uniqueCourseIds.map(id => getDoc(doc(db, 'courses', id))));
        const courseMap = new Map<string, any>();
        courseSnaps.forEach(s => { if (s.exists()) courseMap.set(s.id, s.data()); });

        const courseRows: CourseRow[] = regSnap.docs
          .map(d => {
            const r = d.data();
            const c = courseMap.get(r.courseId);
            return {
              registrationId: d.id,
              registrationStatus: r.status ?? 'active',
              seasonId: r.seasonId ?? '',
              seasonLabel: seasonLabelMap.get(r.seasonId) ?? r.seasonId ?? '',
              danceStyleLabel: c ? (styleLabelMap.get(c.danceStyleId) ?? '') : '',
              levelLabel: c ? (levelLabelMap.get(c.levelId) ?? '') : '',
              dayOfWeek: c?.dayOfWeek ?? 0,
              startTime: c?.startTime ?? '',
              endTime: c?.endTime ?? '',
              courseName: c?.name,
            };
          })
          .filter(r => r.registrationStatus !== 'cancelled')
          .sort((a, b) => b.seasonId.localeCompare(a.seasonId));

        setCourses(courseRows);
      } finally {
        setLoading(false);
      }
    })();
  }, [dancerId]);

  if (loading) return <div className="text-center py-12 text-gray-400 text-sm">Chargement…</div>;
  if (!dancer) return <div className="text-center py-12 text-gray-400 text-sm">Danseur introuvable.</div>;

  const phone = dancer.phone || account?.phone;

  // Group courses by season
  const coursesBySeason = courses.reduce<Record<string, CourseRow[]>>((acc, r) => {
    if (!acc[r.seasonId]) acc[r.seasonId] = [];
    acc[r.seasonId].push(r);
    return acc;
  }, {});

  return (
    <div>
      <div className="flex items-center gap-3 mb-6">
        <button
          type="button"
          onClick={() => router.back()}
          className="text-sm text-gray-400 hover:text-gray-700"
        >
          ← Danseurs
        </button>
        <h1 className="text-2xl font-bold text-gray-900">{dancer.firstName} {dancer.lastName}</h1>
      </div>

      {/* Info card */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 mb-6">
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-full overflow-hidden bg-blue-100 flex items-center justify-center flex-shrink-0">
              {dancer.photoUrl
                ? <img src={dancer.photoUrl} alt="Photo" className="w-full h-full object-cover" />
                : <span className="text-blue-700 font-bold text-xl">{dancer.firstName[0]}{dancer.lastName[0]}</span>
              }
            </div>
            <div>
              <p className="text-lg font-semibold text-gray-900">{dancer.firstName} {dancer.lastName}</p>
              {dancer.memberNumber && (
                <p className="text-xs text-gray-400 mt-0.5">N° {dancer.memberNumber}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {dancer.isMinor && (
              <span className="text-xs bg-yellow-100 text-yellow-700 px-2 py-0.5 rounded-full font-medium">Mineur</span>
            )}
            <button
              onClick={handleSendQrCode}
              disabled={sendingQr || !dancer.accountId}
              title={!dancer.accountId ? "Ce danseur n'est rattaché à aucun compte" : undefined}
              className="text-xs font-medium text-blue-600 border border-blue-200 rounded-lg px-3 py-1.5 hover:bg-blue-50 disabled:opacity-50"
            >
              {sendingQr ? 'Envoi…' : 'Envoyer le QR code par email'}
            </button>
          </div>
        </div>

        {qrResult && (
          <p className={`text-xs mb-2 ${qrResult.ok ? 'text-green-600' : 'text-red-600'}`}>{qrResult.message}</p>
        )}

        <div className="flex items-center justify-between mb-2">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Informations personnelles</p>
          {!editingInfo ? (
            <button onClick={() => { setPendingInfo(dancerToPendingInfo(dancer)); setEditingInfo(true); }}
              className="text-xs text-blue-600 hover:text-blue-800 font-medium">Modifier</button>
          ) : (
            <div className="flex gap-2">
              <button onClick={handleSaveInfo} disabled={savingInfo}
                className="text-xs bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 disabled:opacity-50">
                {savingInfo ? 'Enregistrement…' : 'Enregistrer'}
              </button>
              <button onClick={() => { setEditingInfo(false); setInfoError(''); }}
                className="text-xs text-gray-500 hover:text-gray-700">Annuler</button>
            </div>
          )}
        </div>

        {editingInfo && infoError && (
          <p className="mb-3 text-sm text-red-600" role="alert">{infoError}</p>
        )}

        {!editingInfo ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <InfoRow label="Prénom" value={dancer.firstName} />
          <InfoRow label="Nom" value={dancer.lastName} />
          <InfoRow label="Email" value={account?.email} />
          <InfoRow label="N° adhérent" value={dancer.memberNumber} />
          <InfoRow label="Téléphone" value={phone} disabled={!fieldConfig.phone.enabled && !!phone} />
          <InfoRow label="Date de naissance" value={formatDate(dancer.birthDate)} disabled={!fieldConfig.birthDate.enabled && !!dancer.birthDate} />
          <InfoRow label="Genre" value={genderLabel(dancer.gender)} disabled={!fieldConfig.gender.enabled && !!dancer.gender} />
          <InfoRow label="Rue" value={dancer.street} disabled={!fieldConfig.street.enabled && !!dancer.street} />
          <InfoRow label="Code postal" value={dancer.postalCode} disabled={!fieldConfig.postalCode.enabled && !!dancer.postalCode} />
          <InfoRow label="Ville" value={dancer.city} disabled={!fieldConfig.city.enabled && !!dancer.city} />
          <InfoRow label="Profession" value={dancer.profession} disabled={!fieldConfig.profession.enabled && !!dancer.profession} />
          <InfoRow label="Notes médicales" value={dancer.medicalNotes} disabled={!fieldConfig.medicalNotes.enabled && !!dancer.medicalNotes} />
        </div>
        ) : pendingInfo && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <EditField label="Prénom">
            <input type="text" className={INPUT} value={pendingInfo.firstName}
              onChange={e => setPendingInfo(p => p && { ...p, firstName: e.target.value })} />
          </EditField>
          <EditField label="Nom">
            <input type="text" className={INPUT} value={pendingInfo.lastName}
              onChange={e => setPendingInfo(p => p && { ...p, lastName: e.target.value })} />
          </EditField>
          <EditField label="N° adhérent">
            <input type="text" className={INPUT} value={pendingInfo.memberNumber}
              onChange={e => setPendingInfo(p => p && { ...p, memberNumber: e.target.value })} />
          </EditField>
          <EditField label="Téléphone">
            <input type="tel" className={INPUT} value={pendingInfo.phone}
              onChange={e => setPendingInfo(p => p && { ...p, phone: e.target.value })} />
          </EditField>
          <EditField label="Date de naissance">
            <BirthDateSelect value={pendingInfo.birthDate}
              onChange={v => setPendingInfo(p => p && { ...p, birthDate: v })} />
          </EditField>
          <EditField label="Genre">
            <select className={INPUT} value={pendingInfo.gender}
              onChange={e => setPendingInfo(p => p && { ...p, gender: e.target.value })}>
              <option value="">— Choisir —</option>
              {GENDER_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </EditField>
          <EditField label="Rue">
            <input type="text" className={INPUT} value={pendingInfo.street}
              onChange={e => setPendingInfo(p => p && { ...p, street: e.target.value })} />
          </EditField>
          <EditField label="Code postal">
            <input type="text" className={INPUT} value={pendingInfo.postalCode}
              onChange={e => setPendingInfo(p => p && { ...p, postalCode: e.target.value })} />
          </EditField>
          <EditField label="Ville">
            <input type="text" className={INPUT} value={pendingInfo.city}
              onChange={e => setPendingInfo(p => p && { ...p, city: e.target.value })} />
          </EditField>
          <EditField label="Profession">
            <input type="text" className={INPUT} value={pendingInfo.profession}
              onChange={e => setPendingInfo(p => p && { ...p, profession: e.target.value })} />
          </EditField>
          <div className="col-span-2 sm:col-span-3">
            <EditField label="Notes médicales">
              <textarea className={INPUT} rows={2} value={pendingInfo.medicalNotes}
                onChange={e => setPendingInfo(p => p && { ...p, medicalNotes: e.target.value })} />
            </EditField>
          </div>
          <EditField label="Contact d'urgence — nom">
            <input type="text" className={INPUT} value={pendingInfo.emergencyContactName}
              onChange={e => setPendingInfo(p => p && { ...p, emergencyContactName: e.target.value })} />
          </EditField>
          <EditField label="Contact d'urgence — téléphone">
            <input type="tel" className={INPUT} value={pendingInfo.emergencyContactPhone}
              onChange={e => setPendingInfo(p => p && { ...p, emergencyContactPhone: e.target.value })} />
          </EditField>
          <div className="flex flex-col justify-end gap-2 pb-1.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={pendingInfo.isMinor}
                onChange={e => setPendingInfo(p => p && { ...p, isMinor: e.target.checked })}
                className="w-4 h-4 rounded" />
              <span className="text-sm text-gray-700">Mineur</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={pendingInfo.healthCertificate}
                onChange={e => setPendingInfo(p => p && { ...p, healthCertificate: e.target.checked })}
                className="w-4 h-4 rounded" />
              <span className="text-sm text-gray-700">Certificat médical fourni</span>
            </label>
            {(isAdmin || isBureau) && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={pendingInfo.licenseFfdanse}
                  onChange={e => setPendingInfo(p => p && { ...p, licenseFfdanse: e.target.checked })}
                  className="w-4 h-4 rounded" />
                <span className="text-sm text-gray-700">Licence FFDanse</span>
              </label>
            )}
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={pendingInfo.googleContactOptOut}
                onChange={e => setPendingInfo(p => p && { ...p, googleContactOptOut: e.target.checked })}
                className="w-4 h-4 rounded" />
              <span className="text-sm text-gray-700">Retiré des listes de diffusion Google</span>
            </label>
          </div>
        </div>
        )}

        {/* Licence FFDanse - visible pour tous pour tester */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mt-4">
          <div className="col-span-2 sm:col-span-3 border-2 border-red-500 rounded-lg p-4">
            <p className="text-sm font-semibold text-gray-900 mb-2">Licence FFDanse</p>
            <div className="flex items-center gap-3">
              <input type="checkbox" disabled checked={dancer.licenseFfdanse ?? false} className="w-5 h-5 rounded" />
              <span className="text-sm text-gray-700">{dancer.licenseFfdanse ? 'Oui' : 'Non'}</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mt-4">
          <div className="col-span-2 sm:col-span-3">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-gray-400">Rôles & statut</p>
              {!editingRoles ? (
                <button onClick={() => { setPendingRoles(dancer.roles); setPendingActive(dancer.isActive); setEditingRoles(true); }}
                  className="text-xs text-blue-600 hover:text-blue-800 font-medium">Modifier</button>
              ) : (
                <div className="flex gap-2">
                  <button onClick={handleSaveRoles} disabled={savingRoles}
                    className="text-xs bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 disabled:opacity-50">
                    {savingRoles ? 'Enregistrement…' : 'Enregistrer'}
                  </button>
                  <button onClick={() => setEditingRoles(false)}
                    className="text-xs text-gray-500 hover:text-gray-700">Annuler</button>
                </div>
              )}
            </div>
            {!editingRoles ? (
              <div className="flex gap-1.5 flex-wrap">
                <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${dancer.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-400'}`}>
                  {dancer.isActive ? 'Actif' : 'Inactif'}
                </span>
                {dancer.roles.map(r => {
                  const label = allRoles.find(x => x.key === r)?.label ?? r;
                  return <span key={r} className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-medium">{label}</span>;
                })}
              </div>
            ) : (
              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={pendingActive} onChange={e => setPendingActive(e.target.checked)}
                    className="w-4 h-4 rounded" />
                  <span className="text-sm text-gray-700">Compte actif</span>
                </label>
                <div className="border-t border-gray-100 pt-2 grid grid-cols-2 gap-2">
                  {allRoles.map(role => (
                    <label key={role.key} className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox"
                        checked={pendingRoles.includes(role.key)}
                        onChange={e => setPendingRoles(prev =>
                          e.target.checked ? [...prev, role.key] : prev.filter(r => r !== role.key)
                        )}
                        className="w-4 h-4 rounded" />
                      <span className="text-sm text-gray-700">{role.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {!editingInfo && dancer.emergencyContact && (dancer.emergencyContact.name || dancer.emergencyContact.phone) && (
          <div className="mt-4 pt-4 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2 flex items-center">
              Contact d'urgence
              {!fieldConfig.emergencyContact.enabled && <DisabledBadge />}
            </p>
            <div className="flex gap-6">
              <InfoRow label="Nom" value={dancer.emergencyContact.name} />
              <InfoRow label="Téléphone" value={dancer.emergencyContact.phone} />
            </div>
          </div>
        )}
        {!editingInfo && dancer.healthCertificate && (
          <div className="mt-4 pt-4 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1 flex items-center">
              Certificat médical
              {!fieldConfig.healthCertificate.enabled && <DisabledBadge />}
            </p>
            <p className="text-sm text-green-700">Fourni</p>
          </div>
        )}

        {/* Détacher du compte — proposé seulement si le compte garde au moins
            un autre danseur, sinon il se retrouverait sans aucun danseur. */}
        {!editingInfo && !editingRoles && account && (
          <div className="mt-4 pt-4 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
              Rattachement au compte
            </p>
            {account.dancerIds.length > 1 ? (
              <>
                <button
                  onClick={handleDetach}
                  disabled={detaching}
                  className="text-sm font-medium text-red-600 hover:text-red-700 disabled:opacity-50"
                >
                  {detaching ? 'Détachement…' : 'Détacher ce danseur du compte'}
                </button>
                <p className="mt-1 text-xs text-gray-400">
                  La fiche et tout l&apos;historique (présences, cotisations, documents) sont conservés.
                </p>
              </>
            ) : (
              <p className="text-xs text-gray-400">
                Seul danseur du compte : le détachement laisserait le compte sans aucun danseur.
              </p>
            )}
            {detachError && <p className="mt-2 text-sm text-red-600" role="alert">{detachError}</p>}
          </div>
        )}

        {/* Rattacher à un compte — uniquement pour un danseur détaché. Le
            titulaire du compte cible doit accepter depuis son application :
            rien n'est modifié tant qu'il n'a pas répondu. */}
        {!editingInfo && !editingRoles && !dancer.accountId && (
          <div className="mt-4 pt-4 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
              Rattacher à un compte
            </p>

            {pendingAttach?.status === 'pending' ? (
              <p className="text-sm text-amber-700">
                Demande envoyée à {pendingAttach.targetAccountEmail} — en attente de sa réponse.
              </p>
            ) : (
              <>
                {pendingAttach?.status === 'refused' && (
                  <p className="mb-2 text-sm text-red-600">
                    {pendingAttach.targetAccountEmail} a refusé le rattachement. Vous pouvez proposer un autre compte.
                  </p>
                )}
                {pendingAttach?.status === 'failed' && (
                  <p className="mb-2 text-sm text-red-600">
                    Le rattachement n&apos;a pas pu être finalisé (fiche déjà rattachée entre-temps).
                  </p>
                )}

                <div className="flex gap-2 max-w-md">
                  <input
                    type="email"
                    value={reattachEmail}
                    onChange={e => setReattachEmail(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleSearchAccount(); }}
                    placeholder="E-mail du compte d’accueil"
                    className="flex-1 border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                  />
                  <button
                    onClick={handleSearchAccount}
                    disabled={!reattachEmail.trim() || reattachSearching}
                    className="text-sm bg-gray-100 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-200 disabled:opacity-50 shrink-0"
                  >
                    {reattachSearching ? 'Recherche…' : 'Rechercher'}
                  </button>
                </div>

                {reattachTarget && (
                  <div className="mt-3 bg-gray-50 border border-gray-200 rounded-lg p-3 max-w-md">
                    <p className="text-sm font-medium text-gray-900">
                      {reattachTarget.displayName || '(sans nom)'}
                    </p>
                    <p className="text-xs text-gray-500">{reattachTarget.email}</p>
                    <p className="mt-2 text-xs text-gray-600">
                      {reattachTarget.dancerNames.length > 0
                        ? `Danseurs déjà sur ce compte : ${reattachTarget.dancerNames.join(', ')}`
                        : 'Aucun danseur sur ce compte.'}
                    </p>
                    <button
                      onClick={handleRequestAttach}
                      disabled={reattaching}
                      className="mt-3 text-sm font-medium bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                      {reattaching ? 'Envoi…' : 'Proposer le rattachement'}
                    </button>
                  </div>
                )}

                <p className="mt-2 text-xs text-gray-400">
                  Le titulaire du compte doit accepter depuis son application. Rien n&apos;est modifié tant qu&apos;il n&apos;a pas répondu.
                </p>
              </>
            )}
            {reattachError && <p className="mt-2 text-sm text-red-600" role="alert">{reattachError}</p>}
          </div>
        )}

        {/* Gestion du mot de passe */}
        {account && !editingInfo && !editingRoles && (
          <div className="mt-6 pt-6 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-4">
              Gestion du mot de passe
            </p>

            {resetPasswordMode === null && (
              <div className="space-y-2">
                <button
                  onClick={() => setResetPasswordMode('auto')}
                  className="text-sm font-medium text-blue-600 border border-blue-200 rounded-lg px-4 py-2 hover:bg-blue-50 transition-colors"
                >
                  Générer un mot de passe
                </button>
                <button
                  onClick={() => setResetPasswordMode('manual')}
                  className="text-sm font-medium text-blue-600 border border-blue-200 rounded-lg px-4 py-2 hover:bg-blue-50 transition-colors"
                >
                  Définir un mot de passe personnalisé
                </button>
                <p className="text-xs text-gray-400 mt-2">
                  L'utilisateur devra changer son mot de passe à sa prochaine connexion.
                </p>
              </div>
            )}

            {resetPasswordMode === 'auto' && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-3">
                <p className="text-sm text-amber-800">
                  Le mot de passe sera généré automatiquement (email + nom de famille).
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={handleResetPassword}
                    disabled={resettingPassword}
                    className="text-sm font-medium bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {resettingPassword ? 'Traitement…' : 'Confirmer'}
                  </button>
                  <button
                    onClick={() => { setResetPasswordMode(null); setPasswordError(''); setPasswordSuccess(null); }}
                    className="text-sm text-gray-600 hover:text-gray-800 px-4 py-2"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            )}

            {resetPasswordMode === 'manual' && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 space-y-3">
                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={manualPassword}
                    onChange={e => setManualPassword(e.target.value)}
                    placeholder="Nouveau mot de passe (min. 6 caractères)"
                    className="flex-1 border border-blue-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="shrink-0 text-sm font-medium bg-white border border-blue-300 text-blue-600 px-2.5 py-2 rounded-lg hover:bg-blue-50 hover:border-blue-400 transition-colors"
                    title={showPassword ? 'Masquer' : 'Afficher'}
                  >
                    {showPassword ? '👁️‍🗨️' : '👁️'}
                  </button>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={handleResetPassword}
                    disabled={resettingPassword || !manualPassword.trim()}
                    className="text-sm font-medium bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {resettingPassword ? 'Traitement…' : 'Valider'}
                  </button>
                  <button
                    onClick={() => { setResetPasswordMode(null); setManualPassword(''); setShowPassword(false); setPasswordError(''); setPasswordSuccess(null); }}
                    className="text-sm text-gray-600 hover:text-gray-800 px-4 py-2"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            )}

            {passwordError && <p className="mt-2 text-sm text-red-600" role="alert">{passwordError}</p>}
            {passwordSuccess && (
              <div className="mt-3 bg-green-50 border border-green-200 rounded-lg p-4">
                <p className="text-sm text-green-800">{passwordSuccess.message}</p>
                {passwordSuccess.tempPassword && (
                  <p className="mt-2 text-sm font-mono text-gray-800 bg-white border border-green-200 rounded px-3 py-2">
                    {passwordSuccess.tempPassword}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Gestion de l'email */}
        {account && !editingInfo && !editingRoles && (
          <div className="mt-6 pt-6 border-t border-gray-100">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-4">
              Gestion de l'email
            </p>

            {!editingEmail ? (
              <div>
                <p className="text-sm text-gray-700 mb-3">Email actuel : <span className="font-mono font-semibold">{account.email}</span></p>
                <button
                  onClick={() => setEditingEmail(true)}
                  className="text-sm font-medium text-blue-600 border border-blue-200 rounded-lg px-4 py-2 hover:bg-blue-50 transition-colors"
                >
                  Changer l'email
                </button>
              </div>
            ) : (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 space-y-3">
                <input
                  type="email"
                  value={newEmail}
                  onChange={e => setNewEmail(e.target.value)}
                  placeholder="Nouvel email"
                  className="w-full border border-blue-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                />
                <div className="flex gap-2">
                  <button
                    onClick={handleUpdateEmail}
                    disabled={updatingEmail || !newEmail.trim()}
                    className="text-sm font-medium bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                  >
                    {updatingEmail ? 'Traitement…' : 'Valider'}
                  </button>
                  <button
                    onClick={() => { setEditingEmail(false); setNewEmail(''); setEmailError(''); setEmailSuccess(null); }}
                    className="text-sm text-gray-600 hover:text-gray-800 px-4 py-2"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            )}

            {emailError && <p className="mt-2 text-sm text-red-600" role="alert">{emailError}</p>}
            {emailSuccess && <p className="mt-2 text-sm text-green-600">{emailSuccess}</p>}

            {account.emailHistory && account.emailHistory.length > 0 && (
              <div className="mt-4 pt-4 border-t border-gray-100">
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Historique des emails</p>
                <div className="space-y-2">
                  {account.emailHistory.map((entry: any, i: number) => (
                    <div key={i} className="text-xs text-gray-600 bg-gray-50 rounded px-3 py-2">
                      <p><span className="font-mono">{entry.email}</span> → <span className="text-gray-400">changé le {entry.changedAt ? new Date(entry.changedAt.seconds * 1000).toLocaleDateString('fr-FR') : '?'}</span></p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inscriptions aux cours */}
      <h2 className="text-base font-semibold text-gray-900 mb-3">
        Cours
        {account && account.dancerIds.length > 1 && (
          <span className="ml-2 text-xs font-normal text-gray-400">(ensemble du compte)</span>
        )}
      </h2>

      {Object.keys(coursesBySeason).length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 text-center text-sm text-gray-400 mb-6">
          Aucune inscription active.
        </div>
      ) : (
        <div className="space-y-3 mb-6">
          {Object.entries(coursesBySeason).map(([seasonId, rows]) => (
            <div key={seasonId} className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">
                {rows[0]?.seasonLabel || seasonId}
              </p>
              <div className="space-y-2">
                {rows.map(r => (
                  <div key={r.registrationId} className="flex items-center justify-between py-1.5 border-b border-gray-50 last:border-0">
                    <div>
                      <p className="text-sm font-medium text-gray-800">
                        {r.danceStyleLabel || r.courseName || '—'}
                        {r.levelLabel && <span className="text-gray-400 font-normal"> · {r.levelLabel}</span>}
                      </p>
                      {(r.dayOfWeek !== undefined || r.startTime) && (
                        <p className="text-xs text-gray-400 mt-0.5">
                          {DAY_LABEL[r.dayOfWeek]} {r.startTime}{r.endTime && `–${r.endTime}`}
                        </p>
                      )}
                    </div>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${REG_STATUS_COLOR[r.registrationStatus] ?? 'bg-gray-100 text-gray-500'}`}>
                      {REG_STATUS_LABEL[r.registrationStatus] ?? r.registrationStatus}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Cotisations */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold text-gray-900">Cotisations</h2>
        {activeSeason && !entries.some(e => e.seasonId === activeSeason.id) && (
          <button
            onClick={handleGrantFreeMembership}
            disabled={grantingFree}
            className="text-xs font-medium text-blue-600 border border-blue-200 rounded-lg px-3 py-1.5 hover:bg-blue-50 disabled:opacity-50"
          >
            {grantingFree ? 'Validation…' : `Valider sans cotisation (${activeSeason.label})`}
          </button>
        )}
      </div>
      {grantFreeError && <p className="text-xs text-red-600 mb-3">{grantFreeError}</p>}

      {entries.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-sm text-gray-400">
          Aucune cotisation enregistrée.
        </div>
      ) : (
        <div className="space-y-4">
          {entries.map(entry => (
            <div key={entry.id} className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
              <div className="flex items-start justify-between mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-gray-900">{entry.seasonLabel}</p>
                    {entry.kind === 'group' && (
                      <span className="text-xs bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-medium">Groupe</span>
                    )}
                  </div>
                  {entry.kind === 'group' && entry.groupDancerNames.length > 0 && (
                    <p className="text-xs text-gray-400 mt-0.5">Avec : {entry.groupDancerNames.join(', ')}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_COLOR[entry.status] ?? 'bg-gray-100 text-gray-500'}`}>
                    {STATUS_LABEL[entry.status] ?? entry.status}
                  </span>
                  {entry.status === 'pending' && entry.installmentIds.length === 0 && (
                    <button
                      onClick={() => openCompletePanel(entry.id)}
                      className="text-xs text-blue-600 hover:text-blue-800 font-medium"
                    >
                      Compléter l'échéancier
                    </button>
                  )}
                  {(entry.status === 'pending' || entry.status === 'approved') && (
                    <button
                      onClick={() => openCancelPanel(entry.id)}
                      className="text-xs text-red-600 hover:text-red-800 font-medium"
                    >
                      Annuler l'adhésion
                    </button>
                  )}
                  {isAdmin && (entry.status === 'rejected' || entry.status === 'cancelled' || entry.status === 'pending') && entry.totalPaid === 0 && (
                    <button
                      onClick={() => openDeletePanel(entry.id)}
                      className="text-xs text-red-600 hover:text-red-800 font-medium"
                    >
                      Supprimer définitivement
                    </button>
                  )}
                </div>
              </div>

              {completingEntryId === entry.id && (() => {
                const method = entry.paymentMethod as PaymentMethod;
                const maxInst = getMaxInstallments(method, true);
                const totalCents = completeInstallments.reduce((sum, i) => {
                  const v = parseFloat(i.amount);
                  return sum + (isNaN(v) ? 0 : Math.round(v * 100));
                }, 0);
                const remaining = entry.totalDue - totalCents;
                return (
                  <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-xl space-y-3">
                    <p className="text-sm font-semibold text-blue-900">
                      Échéancier — {entry.seasonLabel} · {(entry.totalDue / 100).toFixed(2)} € dû · {entry.planLabel}
                    </p>
                    <p className="text-xs text-blue-700">
                      Le danseur a choisi son forfait mais n'a jamais validé les dates de versement. Saisissez-les ici à sa place.
                    </p>

                    <div className="space-y-2">
                      {completeInstallments.map((inst, idx) => (
                        <div key={idx} className="space-y-2 pb-2 border-b border-blue-100 last:border-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-blue-400 w-5">{idx + 1}.</span>
                            <input type="date" value={inst.expectedDate}
                              onChange={e => setCompleteInstallments(prev => prev.map((x, i) => i === idx ? { ...x, expectedDate: e.target.value } : x))}
                              className="flex-1 border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                            <div className="relative w-28">
                              <input type="number" step="0.01" min="0" value={inst.amount} placeholder="0.00"
                                onChange={e => setCompleteInstallments(prev => prev.map((x, i) => i === idx ? { ...x, amount: e.target.value } : x))}
                                className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50 pr-6" />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">€</span>
                            </div>
                            {completeInstallments.length > 1 && (
                              <button type="button" onClick={() => setCompleteInstallments(prev => prev.filter((_, i) => i !== idx))}
                                className="text-red-400 hover:text-red-600 text-lg leading-none">×</button>
                            )}
                          </div>
                          {method === 'cheque' && (
                            <div className="ml-7 grid grid-cols-3 gap-2">
                              <input type="text" placeholder="N° chèque" value={inst.chequeNumber ?? ''}
                                onChange={e => setCompleteInstallments(prev => prev.map((x, i) => i === idx ? { ...x, chequeNumber: e.target.value } : x))}
                                className="border border-gray-200 rounded-lg px-2 py-1 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                              <input type="text" placeholder="Banque" value={inst.draweeBank ?? ''}
                                onChange={e => setCompleteInstallments(prev => prev.map((x, i) => i === idx ? { ...x, draweeBank: e.target.value } : x))}
                                className="border border-gray-200 rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                              <input type="text" placeholder="Ville" value={inst.draweeCity ?? ''}
                                onChange={e => setCompleteInstallments(prev => prev.map((x, i) => i === idx ? { ...x, draweeCity: e.target.value } : x))}
                                className="border border-gray-200 rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/50" />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between">
                      <button type="button" onClick={() => setCompleteInstallments(prev => [...prev, nextInstallment(prev)])}
                        disabled={completeInstallments.length >= maxInst}
                        className="text-xs text-blue-600 hover:text-blue-800 font-medium disabled:opacity-40 disabled:cursor-not-allowed">
                        + Ajouter un versement
                      </button>
                      <span className="text-xs text-blue-400">{completeInstallments.length}/{maxInst} versement{maxInst > 1 ? 's' : ''}</span>
                    </div>

                    <div className={`flex justify-between items-center text-xs font-semibold pt-1 border-t border-blue-100 ${Math.abs(remaining) > 0 ? 'text-orange-600' : 'text-green-700'}`}>
                      <span>Total saisi</span>
                      <span>{(totalCents / 100).toFixed(2)} € {remaining !== 0 && `(reste ${(remaining / 100).toFixed(2)} €)`}</span>
                    </div>

                    {completeError && <p className="text-xs text-red-600">{completeError}</p>}

                    <div className="flex gap-2">
                      <button onClick={() => handleCompleteInstallments(entry)} disabled={completeSaving || Math.abs(remaining) > 0}
                        className="text-xs bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 disabled:opacity-50 font-medium">
                        {completeSaving ? 'Enregistrement…' : 'Enregistrer l\'échéancier'}
                      </button>
                      <button onClick={() => setCompletingEntryId(null)} disabled={completeSaving}
                        className="text-xs text-gray-500 hover:text-gray-700">
                        Annuler
                      </button>
                    </div>
                  </div>
                );
              })()}

              {cancelingEntryId === entry.id && (
                <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-xl space-y-3">
                  <p className="text-sm font-semibold text-red-800">Annulation de l'adhésion — {entry.seasonLabel}</p>
                  <p className="text-xs text-red-700">
                    Déjà encaissé : {(entry.totalPaid / 100).toFixed(2)} € · Restant dû annulé : {((entry.totalDue - entry.totalPaid) / 100).toFixed(2)} € ·{' '}
                    {entry.installments.filter(i => i.status === 'pending').length} échéance{entry.installments.filter(i => i.status === 'pending').length > 1 ? 's' : ''} à venir annulée{entry.installments.filter(i => i.status === 'pending').length > 1 ? 's' : ''}
                  </p>
                  {account && account.dancerIds.length > 1 && (
                    <p className="text-xs text-red-700 font-medium">
                      ⚠️ Les inscriptions aux cours de la saison {entry.seasonLabel} seront annulées pour l'ensemble du compte ({account.dancerIds.length} danseurs), pas seulement pour {dancer?.firstName}.
                    </p>
                  )}

                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Motif (validé par le club)</label>
                    <textarea
                      value={cancelReason}
                      onChange={e => setCancelReason(e.target.value)}
                      rows={2}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400"
                      placeholder="ex : déménagement, raison médicale…"
                    />
                  </div>

                  <div>
                    <label className="block text-xs text-gray-600 mb-1">Remboursement</label>
                    <div className="flex gap-3 mb-2">
                      {(['none', 'partial', 'full'] as const).map(choice => (
                        <label key={choice} className="flex items-center gap-1.5 text-sm cursor-pointer">
                          <input type="radio" checked={refundChoice === choice} onChange={() => setRefundChoice(choice)} />
                          {choice === 'none' ? 'Aucun' : choice === 'partial' ? 'Partiel' : `Total (${(entry.totalPaid / 100).toFixed(2)} €)`}
                        </label>
                      ))}
                    </div>
                    {refundChoice !== 'none' && (
                      <div className="grid grid-cols-3 gap-2">
                        {refundChoice === 'partial' && (
                          <input
                            type="text"
                            value={refundAmountInput}
                            onChange={e => setRefundAmountInput(e.target.value)}
                            placeholder="Montant en €"
                            className="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400"
                          />
                        )}
                        <select
                          value={refundMethod}
                          onChange={e => setRefundMethod(e.target.value as typeof refundMethod)}
                          className="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400"
                        >
                          <option value="transfer">Virement</option>
                          <option value="cheque">Chèque</option>
                          <option value="cash">Espèces</option>
                        </select>
                        <input
                          type="text"
                          value={refundReference}
                          onChange={e => setRefundReference(e.target.value)}
                          placeholder="Référence (optionnel)"
                          className="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-400"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs text-gray-600 mb-1">
                      Tapez <span className="font-mono font-semibold">ANNULER</span> pour confirmer
                    </label>
                    <input
                      type="text"
                      value={cancelConfirmText}
                      onChange={e => setCancelConfirmText(e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-400"
                    />
                  </div>

                  {cancelError && <p className="text-xs text-red-700">{cancelError}</p>}

                  <div className="flex gap-2">
                    <button
                      onClick={() => handleCancelMembership(entry)}
                      disabled={cancelSaving || cancelConfirmText.trim().toUpperCase() !== 'ANNULER' || !cancelReason.trim()}
                      className="bg-red-600 text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-red-700 disabled:opacity-50"
                    >
                      {cancelSaving ? 'Traitement…' : 'Confirmer l\'annulation'}
                    </button>
                    <button
                      onClick={() => setCancelingEntryId(null)}
                      className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2"
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              )}

              {deletingEntryId === entry.id && (
                <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-xl space-y-3">
                  <p className="text-sm font-semibold text-red-800">Suppression définitive — {entry.seasonLabel}</p>
                  <p className="text-xs text-red-700">
                    Le plan{entry.kind === 'group' ? ' groupé' : ''} et ses {entry.installmentIds.length} versement{entry.installmentIds.length > 1 ? 's' : ''}
                    {' '}seront effacés sans laisser de trace — action irréversible, à réserver aux plans créés par erreur.
                  </p>

                  <div>
                    <label className="block text-xs text-gray-600 mb-1">
                      Tapez <span className="font-mono font-semibold">SUPPRIMER</span> pour confirmer
                    </label>
                    <input
                      type="text"
                      value={deleteConfirmText}
                      onChange={e => setDeleteConfirmText(e.target.value)}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-red-400"
                    />
                  </div>

                  {deleteError && <p className="text-xs text-red-700">{deleteError}</p>}

                  <div className="flex gap-2">
                    <button
                      onClick={() => handleDeleteMembership(entry)}
                      disabled={deleteSaving || deleteConfirmText.trim().toUpperCase() !== 'SUPPRIMER'}
                      className="bg-red-600 text-white text-sm font-semibold px-4 py-2 rounded-lg hover:bg-red-700 disabled:opacity-50"
                    >
                      {deleteSaving ? 'Suppression…' : 'Confirmer la suppression'}
                    </button>
                    <button
                      onClick={() => setDeletingEntryId(null)}
                      className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2"
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-4">
                {entry.planLabel && (
                  <div>
                    <p className="text-xs text-gray-400">Plan</p>
                    <p className="text-sm font-medium text-gray-800">{entry.planLabel}</p>
                  </div>
                )}
                <div>
                  <p className="text-xs text-gray-400">Mode de paiement</p>
                  <p className="text-sm font-medium text-gray-800">{METHOD_LABEL[entry.paymentMethod] ?? (entry.paymentMethod || '—')}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400">Total dû</p>
                  <p className="text-sm font-semibold text-gray-900">{(entry.totalDue / 100).toFixed(2)} €</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400">Total encaissé</p>
                  <p className={`text-sm font-semibold ${entry.totalPaid >= entry.totalDue ? 'text-green-700' : 'text-gray-900'}`}>
                    {(entry.totalPaid / 100).toFixed(2)} €
                  </p>
                </div>
                {!!entry.refundAmount && (
                  <div>
                    <p className="text-xs text-gray-400">Remboursé</p>
                    <p className="text-sm font-semibold text-red-700">
                      {(entry.refundAmount / 100).toFixed(2)} €
                      {entry.refundMethod && (
                        <span className="text-xs font-normal text-gray-500 ml-1">
                          ({METHOD_LABEL[entry.refundMethod] ?? entry.refundMethod}{entry.refundReference ? ` · ${entry.refundReference}` : ''})
                        </span>
                      )}
                    </p>
                  </div>
                )}
              </div>

              <div className="border-t border-gray-100 pt-4">
                {entry.installments.length > 0 ? (
                  <>
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Versements</p>
                    <div className="space-y-2">
                      {entry.installments.map((inst, idx) => (
                        <div key={inst.id} className="py-1">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                              <span className="text-xs text-gray-400 w-5 text-right">{idx + 1}.</span>
                              <span className="text-sm text-gray-700">
                                {inst.expectedDate ? new Date(inst.expectedDate + 'T12:00:00').toLocaleDateString('fr-FR') : inst.expectedDate}
                              </span>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                                inst.status === 'paid' ? 'bg-green-100 text-green-700'
                                : inst.status === 'cancelled' ? 'bg-gray-100 text-gray-500'
                                : 'bg-orange-100 text-orange-700'
                              }`}>
                                {inst.status === 'paid' ? 'Encaissé' : inst.status === 'cancelled' ? 'Annulé' : 'En attente'}
                              </span>
                              <span className="text-sm font-medium text-gray-800 w-20 text-right">
                                {(inst.amount / 100).toFixed(2)} €
                              </span>
                            </div>
                          </div>
                          {inst.method === 'cheque' && (inst.chequeNumber || inst.draweeBank || inst.draweeCity) && (
                            <p className="text-xs text-gray-400 ml-8 mt-0.5">
                              {[
                                inst.chequeNumber ? `N° ${inst.chequeNumber}` : null,
                                inst.draweeBank,
                                inst.draweeCity,
                              ].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-gray-400">Aucun versement planifié.</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Champs personnalisés */}
      {customFields.length > 0 && (
        <>
          <div className="flex items-center justify-between mt-6 mb-3">
            <h2 className="text-base font-semibold text-gray-900">Informations complémentaires</h2>
            {!editingCustom ? (
              <button onClick={() => { setPendingCustom({ ...(dancer.customFields ?? {}) }); setEditingCustom(true); }}
                className="text-xs text-blue-600 hover:text-blue-800 font-medium">Modifier</button>
            ) : (
              <div className="flex gap-2">
                <button onClick={handleSaveCustom} disabled={savingCustom}
                  className="text-xs bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 disabled:opacity-50">
                  {savingCustom ? 'Enregistrement…' : 'Enregistrer'}
                </button>
                <button onClick={() => setEditingCustom(false)}
                  className="text-xs text-gray-500 hover:text-gray-700">Annuler</button>
              </div>
            )}
          </div>
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
            {(() => {
              const dancerCustom = dancer.customFields ?? {};
              const byCategory = customFields.reduce<Record<string, CustomField[]>>((acc, f) => {
                const cat = f.category ?? '';
                if (!acc[cat]) acc[cat] = [];
                acc[cat].push(f);
                return acc;
              }, {});

              return Object.entries(byCategory).map(([cat, fields]) => (
                <div key={cat} className="mb-4 last:mb-0">
                  {cat && (
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">{cat}</p>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                    {fields.map(field => {
                      if (editingCustom) {
                        const val = pendingCustom[field.key];
                        const setVal = (v: unknown) => setPendingCustom(prev => ({ ...prev, [field.key]: v }));
                        return (
                          <EditField key={field.id} label={field.label}>
                            {field.type === 'checkbox' ? (
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input type="checkbox" checked={!!val} onChange={e => setVal(e.target.checked)} className="w-4 h-4 rounded" />
                                <span className="text-sm text-gray-700">Oui</span>
                              </label>
                            ) : field.type === 'long_text' ? (
                              <textarea className={INPUT} rows={2} value={(val as string) ?? ''} onChange={e => setVal(e.target.value)} />
                            ) : field.type === 'number' ? (
                              <input type="number" className={INPUT} value={(val as number) ?? ''} onChange={e => setVal(e.target.value === '' ? '' : Number(e.target.value))} />
                            ) : field.type === 'date' ? (
                              <input type="date" className={INPUT} value={(val as string) ?? ''} onChange={e => setVal(e.target.value)} />
                            ) : field.type === 'select' ? (
                              <select className={INPUT} value={(val as string) ?? ''} onChange={e => setVal(e.target.value)}>
                                <option value="">—</option>
                                {field.options.map(o => <option key={o} value={o}>{o}</option>)}
                              </select>
                            ) : field.type === 'multiselect' ? (
                              <div className="flex flex-wrap gap-2">
                                {field.options.map(o => {
                                  const arr = (val as string[]) ?? [];
                                  const checked = arr.includes(o);
                                  return (
                                    <label key={o} className="flex items-center gap-1 text-xs cursor-pointer bg-gray-50 border border-gray-200 rounded-full px-2 py-1">
                                      <input type="checkbox" checked={checked}
                                        onChange={e => setVal(e.target.checked ? [...arr, o] : arr.filter(x => x !== o))}
                                        className="w-3 h-3" />
                                      {o}
                                    </label>
                                  );
                                })}
                              </div>
                            ) : field.type === 'file' ? (
                              <p className="text-xs text-gray-400">Non modifiable ici — via l'espace du danseur.</p>
                            ) : (
                              <input type="text" className={INPUT} value={(val as string) ?? ''} onChange={e => setVal(e.target.value)} />
                            )}
                          </EditField>
                        );
                      }

                      const val = dancerCustom[field.key];
                      const hasValue = val !== undefined && val !== null && val !== '' &&
                        !(Array.isArray(val) && val.length === 0);
                      if (!hasValue) return (
                        <div key={field.id}>
                          <p className="text-xs text-gray-400">{field.label}</p>
                          <p className="text-sm text-gray-300">—</p>
                        </div>
                      );
                      return (
                        <div key={field.id}>
                          <p className="text-xs text-gray-400">{field.label}</p>
                          {field.type === 'checkbox' ? (
                            <p className="text-sm text-gray-800">{val ? '✓ Oui' : '✗ Non'}</p>
                          ) : field.type === 'multiselect' ? (
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {(val as string[]).map(v => (
                                <span key={v} className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">{v}</span>
                              ))}
                            </div>
                          ) : field.type === 'file' ? (
                            <a href={val as string} target="_blank" rel="noopener noreferrer"
                              className="text-sm text-blue-600 hover:text-blue-800">
                              Voir le fichier ↗
                            </a>
                          ) : (
                            <p className="text-sm text-gray-800">{String(val)}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ));
            })()}
          </div>
        </>
      )}

      {/* Documents générés */}
      <h2 className="text-base font-semibold text-gray-900 mt-6 mb-3">Documents générés</h2>
      {documents.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-sm text-gray-400">
          Aucun document généré pour le moment.
        </div>
      ) : (
        <div className="space-y-2">
          {documents.map(document => (
            <div key={document.id} className="bg-white rounded-xl border border-gray-200 shadow-sm px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${DOC_TYPE_COLORS[document.type] ?? 'bg-gray-100 text-gray-600'}`}>
                    {DOC_TYPE_LABELS[document.type] ?? document.type}
                  </span>
                  {document.receiptNumber && (
                    <span className="text-xs text-gray-400 font-mono">#{document.receiptNumber}</span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-gray-500">
                  {document.seasonLabel && <span>{document.seasonLabel}</span>}
                  {document.amount != null && <span className="font-semibold text-gray-700">{(document.amount / 100).toFixed(2)} €</span>}
                  <span>{formatDocDate(document.generatedAt)}</span>
                </div>
              </div>
              <a href={document.fileUrl} target="_blank" rel="noopener noreferrer"
                className="shrink-0 text-xs font-semibold text-blue-600 hover:text-blue-800">
                Ouvrir →
              </a>
            </div>
          ))}
        </div>
      )}

      {dancer.accountId && (
        <DancerPrivateMessages
          dancerId={dancerId}
          dancerName={`${dancer.firstName} ${dancer.lastName}`.trim()}
          accountId={dancer.accountId}
        />
      )}

      <DancerAttendanceHistory dancerId={dancerId} />
    </div>
  );
}
