import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Contrast,
  Copy,
  CornerDownRight,
  CreditCard,
  Download,
  FileText,
  Lock,
  MessageCircle,
  MessageSquare,
  Pencil,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  ScanLine,
  Search,
  Send,
  Settings,
  Sliders,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { useClinic } from '../context/ClinicContext';
import {
  db,
  markCollectionSyncHealthy,
  OperationType,
  reportFirestoreListenerError,
  subscribeFirestoreQuery,
} from '../lib/firebase';
import {
  addDaysISO,
  exportToCsv,
  formatDateFR,
  formatMAD,
  generateSafeId,
  matchesSearchTokens,
  todayISO,
} from '../lib/formatters';
import { compressFileToSafeDataUrl } from '../lib/imageCompression';
import {
  buildHierarchicalActRows,
  canAssignParentAct,
  getEligibleParentActs,
} from '../lib/clinicalActsHierarchy';
import {
  computePaymentReconciliation,
  validatePaymentEditAmount,
} from '../lib/paymentReconciliation';
import {
  buildUnifiedPatientActs,
  computePatientFinancialSummary,
} from '../lib/patientFinancials';
import {
  computeDirectoryPaymentStats,
  filterDirectoryPatients,
  getPatientAgeFromBirthDate as getPatientAge,
  PatientAgeGroupFilter,
  PaymentStatusFilter,
  resolvePatientPaymentStatus,
} from '../lib/patientDirectoryFilters';
import {
  fetchWhatsAppMessageStatuses,
  type WhatsAppMessageStatusesResponse,
} from '../lib/smsGateway';
import {
  buildTelUri,
  buildWhatsAppUrl,
  formatSentDateTimeFR,
  stripRecallAppointmentTag,
  triggerExternalActionLink,
} from '../lib/smsReminders';
import {
  canAccessSection,
  ClinicalNote,
  DentitionMode,
  ImagingCategory,
  InsuranceType,
  Invoice,
  InvoiceStatus,
  MedicalDocument,
  Patient,
  PatientImaging,
  Payment,
  PaymentMethod,
  Recall,
  ToothRecord,
  TreatmentPlan,
  TreatmentPlanItem,
} from '../types/dental';
import { OdontogramFDI } from './OdontogramFDI';
import { OdontogramQuoteModal } from './OdontogramQuoteModal';
import { PatientTimeline } from './PatientTimeline';
import { ImagingComparePanel } from './ImagingComparePanel';
import { PatientDebtWaterfall } from './PatientDebtWaterfall';
import { QuickImagingCaptureModal } from './QuickImagingCaptureModal';
import { ConfirmActionModal } from './ConfirmActionModal';
import { AccessDeniedView } from './AccessDeniedView';

export interface PatientsViewProps {
  embeddedPatientId?: string | null;
  onCloseEmbedded?: () => void;
}

export const PatientsView: React.FC<PatientsViewProps> = ({
  embeddedPatientId,
  onCloseEmbedded,
}) => {
  const {
    user,
    actualRole,
    activeRole,
    staffProfile,
    clinicSettings,
    patients,
    clinicalActs,
    appointments,
    recalls,
    staffList,
    actsCatalog,
    treatmentPlans,
    invoices,
    payments,
    labOrders,
    medicalDocuments,
    selectedPatientId,
    setSelectedPatientId,
    permissions,
    ensureCsvPatientSynced,
    ensureCsvInvoiceSynced,
    upsertCsvClinicalActOverride,
    markCsvClinicalActDeleted,
    setPatientClinicalNotes,
    touchPatientUpdatedAt,
    patientFinancialsByPatient,
    saveRecord,
    removeRecord,
    incrementCounter,
    setPrintableDoc,
    gatewayCapabilities,
    sendAppointmentReminder,
    contactPatientDirect,
    setActiveSection,
    logActivity,
    showToast,
  } = useClinic();

  const [searchQuery, setSearchQuery] = useState('');
  const [insuranceFilter, setInsuranceFilter] = useState<string>('all');
  const [ageGroupFilter, setAgeGroupFilter] = useState<PatientAgeGroupFilter>('all');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<PaymentStatusFilter>('all');
  const [callingPatientId, setCallingPatientId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 50;
  const [activeTab, setActiveTab] = useState<
    'odontogram' | 'timeline' | 'notes' | 'history' | 'imaging' | 'finance' | 'sms' | 'messages'
  >('odontogram');
  const [sendingAptAction, setSendingAptAction] = useState<string | null>(null);
  const [sendingDirectChannel, setSendingDirectChannel] = useState<'SMS' | 'WhatsApp' | 'Appel' | null>(null);
  const [waStatusesRes, setWaStatusesRes] = useState<WhatsAppMessageStatusesResponse | null>(null);
  const [syncingWaStatuses, setSyncingWaStatuses] = useState(false);
  const [includeWaFallbackLinks, setIncludeWaFallbackLinks] = useState(false);
  const [copiedWamid, setCopiedWamid] = useState<string | null>(null);
  const [showWaComposeModal, setShowWaComposeModal] = useState(false);
  const [waComposeText, setWaComposeText] = useState('');
  const [waComposeError, setWaComposeError] = useState<string | null>(null);
  const [sendingWaCompose, setSendingWaCompose] = useState(false);
  const [showQuickCaptureModal, setShowQuickCaptureModal] = useState(false);
  const [captureInitialMode, setCaptureInitialMode] = useState<'imaging' | 'document'>('imaging');
  const [annotateTargetImage, setAnnotateTargetImage] = useState<PatientImaging | null>(null);
  const [captureInitialCategory, setCaptureInitialCategory] = useState<ImagingCategory>('Photo Clinique');
  const [quoteTeeth, setQuoteTeeth] = useState<string[] | null>(null);
  const [savingPatient, setSavingPatient] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [deletePatientTarget, setDeletePatientTarget] = useState<Patient | null>(null);
  const [deletingPatient, setDeletingPatient] = useState(false);

  // Subcollections for currently selected patient
  const [imagingList, setImagingList] = useState<PatientImaging[]>([]);
  const [clinicalNotes, setClinicalNotes] = useState<ClinicalNote[]>([]);

  // Patient form modal
  const [showPatientModal, setShowPatientModal] = useState(false);
  const [editingPatient, setEditingPatient] = useState<Patient | null>(null);
  const [patientForm, setPatientForm] = useState({
    firstName: '',
    lastName: '',
    birthDate: '',
    cin: '',
    profession: '',
    phone: '',
    email: '',
    address: '',
    referringDoctor: '',
    insuranceType: 'AMO' as InsuranceType,
    insuranceNumber: '',
    coverageRate: 70,
    assignedPractitionerId: '',
    cardiovascular: false,
    diabetes: false,
    hemophilia: false,
    pregnancy: false,
    drugAllergies: '',
    chronicConditions: '',
    anamnesisNotes: '',
    hasCriticalAlert: false,
    alertSummary: '',
  });

  // Clinical act modal (create & edit)
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [splitActPerTooth, setSplitActPerTooth] = useState(false);
  const [editingActId, setEditingActId] = useState<string | null>(null);
  const [editingActSource, setEditingActSource] = useState<'note' | 'csv' | null>(null);
  const [editingActCreatedBy, setEditingActCreatedBy] = useState<string>('');
  const [noteForm, setNoteForm] = useState({
    parentActId: '',
    date: todayISO(),
    realizationDate: todayISO(),
    tooth: '',
    faces: '',
    actName: actsCatalog[0]?.name || 'Consultation & Bilan complet',
    actCode: actsCatalog[0]?.code || 'C01',
    materials: '',
    report: '',
    amount: actsCatalog[0]?.defaultPrice || 300,
    status: 'En attente' as 'En attente' | 'En cours' | 'Fini',
    practitionerId: '',
  });
  const [actsSearch, setActsSearch] = useState('');
  const [actsFilter, setActsFilter] = useState<'all' | 'unpaid' | 'unbilled'>('all');
  const [busyActId, setBusyActId] = useState<string | null>(null);
  const [deleteActTarget, setDeleteActTarget] = useState<{
    id: string;
    source: 'note' | 'csv';
    isCsvOrigin: boolean;
    actName: string;
    date: string;
    tooth: string;
    price: number;
    linkedInvoiceNumber?: string;
    subActsCount?: number;
  } | null>(null);
  const [deletingAct, setDeletingAct] = useState(false);
  const [payActTarget, setPayActTarget] = useState<{
    id: string;
    source: 'note' | 'csv';
    actCode: string;
    actName: string;
    tooth: string;
    faces: string;
    date: string;
    realizationDate: string;
    practitionerId: string;
    practitionerName: string;
    materials: string;
    report: string;
    price: number;
    receivedAmount: number;
    remainingAmount: number;
    status: string;
    linkedInvoice: Invoice | null;
    createdBy: string;
  } | null>(null);
  const [actPayForm, setActPayForm] = useState({
    amount: 0,
    method: 'Espèces' as PaymentMethod,
    payerType: 'Patient' as 'Patient' | 'Mutuelle',
    isAdvance: false,
    date: todayISO(),
    chequeNumber: '',
    bankName: '',
    chequeDepositDate: todayISO(),
    notes: '',
    printReceiptAfter: false,
  });
  const [savingActPayment, setSavingActPayment] = useState(false);
  const [editingPatientPayment, setEditingPatientPayment] = useState<Payment | null>(null);
  const [editPatientPayForm, setEditPatientPayForm] = useState({
    amount: 0,
    method: 'Espèces' as PaymentMethod,
    payerType: 'Patient' as 'Patient' | 'Mutuelle',
    isAdvance: false,
    date: todayISO(),
    chequeNumber: '',
    bankName: '',
    chequeDepositDate: '',
    notes: '',
  });
  const [savingPatientPaymentEdit, setSavingPatientPaymentEdit] = useState(false);
  const [confirmDeletePatientPayment, setConfirmDeletePatientPayment] = useState<Payment | null>(null);
  const [deletingPatientPayment, setDeletingPatientPayment] = useState(false);

  // Imaging & scanned documents state
  const [selectedImage, setSelectedImage] = useState<PatientImaging | null>(null);
  const [imagingFilter, setImagingFilter] = useState<'all' | 'documents' | 'radios'>('all');
  const [editImagingTarget, setEditImagingTarget] = useState<PatientImaging | null>(null);
  const [editImagingForm, setEditImagingForm] = useState<{
    title: string;
    category: ImagingCategory;
    toothRef: string;
    notes: string;
  }>({ title: '', category: 'Document', toothRef: '', notes: '' });
  const [savingImagingEdit, setSavingImagingEdit] = useState(false);
  const [deleteImagingTarget, setDeleteImagingTarget] = useState<PatientImaging | null>(null);
  const [deletingImaging, setDeletingImaging] = useState(false);
  const [confirmFinishActTarget, setConfirmFinishActTarget] = useState<{
    id: string;
    source: 'note' | 'csv';
    actCode: string;
    actName: string;
    tooth: string;
    faces: string;
    date: string;
    realizationDate: string;
    practitionerId: string;
    practitionerName: string;
    materials: string;
    report: string;
    price: number;
    receivedAmount: number;
    remainingAmount: number;
    linkedInvoice: Invoice | null;
  } | null>(null);
  const [confirmingFinishAct, setConfirmingFinishAct] = useState(false);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [zoom, setZoom] = useState(1);
  const [invertNegatoscope, setInvertNegatoscope] = useState(false);
  const [compareLeftId, setCompareLeftId] = useState<string>('');
  const [compareRightId, setCompareRightId] = useState<string>('');
  const [uploadCategory, setUploadCategory] = useState<ImagingCategory>('Panoramique');
  const [uploadToothRef, setUploadToothRef] = useState('');

  const isEmbedded = Boolean(onCloseEmbedded || embeddedPatientId !== undefined);
  const effectivePatientId =
    embeddedPatientId !== undefined ? embeddedPatientId : selectedPatientId;

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === effectivePatientId) || null,
    [patients, effectivePatientId]
  );
  const selectedPatientIdValue = selectedPatient?.id || '';

  const closeSelectedPatient = () => {
    if (onCloseEmbedded) {
      onCloseEmbedded();
    } else {
      setSelectedPatientId(null);
    }
  };

  const openWaComposeModal = () => {
    if (!selectedPatient || !permissions.canManageRecalls) return;
    if (!selectedPatient.phone?.trim()) {
      showToast('Aucun numéro de téléphone enregistré sur cette fiche patient.', 'error');
      return;
    }
    const patientLabel =
      selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim();
    const clinicName = clinicSettings?.clinicName || 'Cabinet Dentaire Dr. Sara Bchi';
    const clinicPhone = clinicSettings?.phone || '+212603710593';
    setWaComposeText(
      `Bonjour ${patientLabel}, message du ${clinicName}. Pour toute question ou prise de rendez-vous, contactez-nous au ${clinicPhone}.`
    );
    setWaComposeError(null);
    setShowWaComposeModal(true);
  };

  const handleConfirmWaComposeSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient || sendingWaCompose) return;
    const trimmed = waComposeText.trim();
    if (!trimmed) {
      setWaComposeError('Veuillez saisir un message avant l’envoi.');
      return;
    }
    setSendingWaCompose(true);
    setWaComposeError(null);
    try {
      const ok = await contactPatientDirect(selectedPatient, 'WhatsApp', trimmed);
      if (!ok) return;
      const patientLabel =
        selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim();
      showToast(
        gatewayCapabilities.whatsappConfigured
          ? `Message WhatsApp API envoyé à ${patientLabel}.`
          : `WhatsApp ouvert pour ${patientLabel} (lien wa.me).`,
        'success'
      );
      setShowWaComposeModal(false);
    } catch (err) {
      setWaComposeError(
        err instanceof Error ? err.message : "Échec d'envoi du message WhatsApp."
      );
    } finally {
      setSendingWaCompose(false);
    }
  };

  const handleDirectPatientContact = async (channel: 'WhatsApp' | 'SMS' | 'Appel') => {
    if (!selectedPatient || !permissions.canManageRecalls || sendingDirectChannel) return;
    if (!selectedPatient.phone?.trim()) {
      showToast('Aucun numéro de téléphone enregistré sur cette fiche patient.', 'error');
      return;
    }
    if (channel === 'WhatsApp') {
      openWaComposeModal();
      return;
    }
    setSendingDirectChannel(channel);
    try {
      const ok = await contactPatientDirect(selectedPatient, channel);
      if (!ok) return;
      const patientLabel =
        selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim();
      if (channel === 'SMS') {
        showToast(
          gatewayCapabilities.smsConfigured
            ? `SMS envoyé à ${patientLabel}.`
            : `Messages (SMS) ouvert pour ${patientLabel} et journalisé.`,
          'success'
        );
      } else {
        showToast(`Appel initié vers ${patientLabel} (${selectedPatient.phone}).`, 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Échec du contact ${channel}.`, 'error');
    } finally {
      setSendingDirectChannel(null);
    }
  };

  useEffect(() => {
    if (!editingActId && !noteForm.actName.trim() && actsCatalog.length > 0) {
      setNoteForm((prev) => ({
        ...prev,
        actName: actsCatalog[0].name,
        actCode: actsCatalog[0].code,
        amount: actsCatalog[0].defaultPrice,
      }));
    }
  }, [actsCatalog, editingActId, noteForm.actName]);

  useEffect(() => {
    setSelectedImage(null);
    setCompareLeftId('');
    setCompareRightId('');
    setShowQuickCaptureModal(false);
    setAnnotateTargetImage(null);
    setEditImagingTarget(null);
    setDeleteImagingTarget(null);
    setEditingPatientPayment(null);
    setConfirmDeletePatientPayment(null);
    if (!selectedPatientIdValue) {
      setImagingList([]);
      setClinicalNotes([]);
      return;
    }

    const unsubs: Array<() => void> = [];

    if (permissions.canAccessImaging || permissions.canUploadImaging || permissions.canEditOdontogramAndNotes) {
      unsubs.push(
        subscribeFirestoreQuery(
          query(
            collection(db, 'patients', selectedPatientIdValue, 'imaging'),
            where('patientId', '==', selectedPatientIdValue)
          ),
          (snap) => {
            markCollectionSyncHealthy(`patients/${selectedPatientIdValue}/imaging`);
            setImagingList(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PatientImaging, 'id'>) }))
            );
          },
          `patients/${selectedPatientIdValue}/imaging`
        )
      );
    }

    unsubs.push(
      subscribeFirestoreQuery(
        query(
          collection(db, 'patients', selectedPatientIdValue, 'clinicalNotes'),
          where('patientId', '==', selectedPatientIdValue)
        ),
        (snap) => {
          markCollectionSyncHealthy(`patients/${selectedPatientIdValue}/clinicalNotes`);
          const sortedNotes = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<ClinicalNote, 'id'>) }))
            .sort((a, b) => b.date.localeCompare(a.date));
          setClinicalNotes(sortedNotes);
          setPatientClinicalNotes(selectedPatientIdValue, sortedNotes);
        },
        `patients/${selectedPatientIdValue}/clinicalNotes`
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [
    selectedPatientIdValue,
    permissions.canAccessImaging,
    permissions.canUploadImaging,
    permissions.canEditOdontogramAndNotes,
    setPatientClinicalNotes,
  ]);

  useEffect(() => {
    if (
      (activeTab === 'imaging' && !permissions.canAccessImaging) ||
      (activeTab === 'finance' && !permissions.canViewFinancialTotals) ||
      ((activeTab === 'sms' || activeTab === 'messages') && !permissions.canManageRecalls)
    ) {
      setActiveTab('odontogram');
    }
  }, [activeTab, permissions.canAccessImaging, permissions.canViewFinancialTotals, permissions.canManageRecalls]);

  useEffect(() => {
    if (!permissions.canViewFinancialTotals && paymentStatusFilter !== 'all') {
      setPaymentStatusFilter('all');
    }
  }, [permissions.canViewFinancialTotals, paymentStatusFilter]);

  const directoryPaymentStats = useMemo(() => {
    if (!permissions.canViewFinancialTotals) {
      return { totalCount: patients.length, unpaidCount: 0, paidCount: 0, totalPatientBalanceDue: 0 };
    }
    return computeDirectoryPaymentStats(patients, patientFinancialsByPatient);
  }, [patients, patientFinancialsByPatient, permissions.canViewFinancialTotals]);

  const filteredPatients = useMemo(
    () =>
      filterDirectoryPatients(
        patients,
        {
          searchQuery,
          insuranceFilter,
          ageGroupFilter,
          paymentStatusFilter,
          canViewFinancialTotals: permissions.canViewFinancialTotals,
        },
        patientFinancialsByPatient
      ),
    [
      patients,
      searchQuery,
      insuranceFilter,
      ageGroupFilter,
      paymentStatusFilter,
      permissions.canViewFinancialTotals,
      patientFinancialsByPatient,
    ]
  );

  const filteredUnpaidBalanceTotal = useMemo(() => {
    if (!permissions.canViewFinancialTotals) return 0;
    let sum = 0;
    for (const p of filteredPatients) {
      const st = resolvePatientPaymentStatus(p, patientFinancialsByPatient);
      if (st.isUnpaid) sum += st.patientBalanceDue;
    }
    return Math.round(sum * 100) / 100;
  }, [filteredPatients, patientFinancialsByPatient, permissions.canViewFinancialTotals]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, insuranceFilter, ageGroupFilter, paymentStatusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredPatients.length / PAGE_SIZE));
  const paginatedPatients = useMemo(() => {
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredPatients.slice(start, start + PAGE_SIZE);
  }, [filteredPatients, page, totalPages]);

  const practitioners = useMemo(
    () => staffList.filter((s) => s.active && (s.role === 'titulaire' || s.role === 'collaborateur')),
    [staffList]
  );

  const lastVisitDateByPatient = useMemo(() => {
    const today = todayISO();
    const latestByPatient = new Map<string, { date: string; startTime: string }>();
    for (const apt of appointments) {
      if (!apt.patientId || !apt.date) continue;
      if (apt.status === 'Annulé' || apt.status === 'Absent') continue;
      const isCompletedOrActiveVisit =
        apt.status === 'Terminé' ||
        apt.status === 'Au fauteuil' ||
        apt.status === "Arrivé en salle d'attente";
      const isPastAppointment = apt.date < today;
      if (!isCompletedOrActiveVisit && !isPastAppointment) continue;

      const current = latestByPatient.get(apt.patientId);
      const aptTime = apt.startTime || '00:00';
      if (
        !current ||
        apt.date > current.date ||
        (apt.date === current.date && aptTime > current.startTime)
      ) {
        latestByPatient.set(apt.patientId, { date: apt.date, startTime: aptTime });
      }
    }
    const result = new Map<string, string>();
    latestByPatient.forEach((val, key) => {
      result.set(key, val.date);
    });
    return result;
  }, [appointments]);

  const openNewPatientModal = () => {
    setEditingPatient(null);
    setPatientForm({
      firstName: '',
      lastName: '',
      birthDate: '',
      cin: '',
      profession: '',
      phone: '+212 6',
      email: '',
      address: '',
      referringDoctor: '',
      insuranceType: 'AMO',
      insuranceNumber: '',
      coverageRate: 70,
      assignedPractitionerId: user?.uid || practitioners[0]?.uid || '',
      cardiovascular: false,
      diabetes: false,
      hemophilia: false,
      pregnancy: false,
      drugAllergies: '',
      chronicConditions: '',
      anamnesisNotes: '',
      hasCriticalAlert: false,
      alertSummary: '',
    });
    setShowPatientModal(true);
  };

  const openEditPatientModal = (p: Patient) => {
    setEditingPatient(p);
    setPatientForm({
      firstName: p.firstName,
      lastName: p.lastName,
      birthDate: p.birthDate || '',
      cin: p.cin || '',
      profession: p.profession || '',
      phone: p.phone,
      email: p.email || '',
      address: p.address || '',
      referringDoctor: p.referringDoctor || '',
      insuranceType: p.insuranceType,
      insuranceNumber: p.insuranceNumber || '',
      coverageRate: p.coverageRate,
      assignedPractitionerId: p.assignedPractitionerId,
      cardiovascular: Boolean(p.anamnesis?.cardiovascular),
      diabetes: Boolean(p.anamnesis?.diabetes),
      hemophilia: Boolean(p.anamnesis?.hemophilia),
      pregnancy: Boolean(p.anamnesis?.pregnancy),
      drugAllergies: p.anamnesis?.drugAllergies || '',
      chronicConditions: p.anamnesis?.chronicConditions || '',
      anamnesisNotes: p.anamnesis?.notes || '',
      hasCriticalAlert: p.hasCriticalAlert,
      alertSummary: p.alertSummary || '',
    });
    setShowPatientModal(true);
  };

  const handleSavePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || savingPatient) return;
    const safeFirstName = patientForm.firstName.trim().slice(0, 80);
    const safeLastName = patientForm.lastName.trim().slice(0, 80);
    if (!safeFirstName || !safeLastName) {
      showToast('Veuillez renseigner le prénom et le nom du patient.', 'error');
      return;
    }

    const autoAlert =
      patientForm.hasCriticalAlert ||
      patientForm.cardiovascular ||
      patientForm.diabetes ||
      patientForm.hemophilia ||
      Boolean(patientForm.drugAllergies.trim()) ||
      Boolean(patientForm.alertSummary.trim());

    const autoSummary = (
      patientForm.alertSummary.trim() ||
      [
        patientForm.drugAllergies ? `Allergie : ${patientForm.drugAllergies.trim()}` : '',
        patientForm.diabetes ? 'Diabète' : '',
        patientForm.cardiovascular ? 'Antécédent cardiovasculaire' : '',
        patientForm.hemophilia ? 'Risque hémorragique / Hémophilie' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    ).slice(0, 250);

    const safeCoverage = Math.max(0, Math.min(100, Math.round(Number(patientForm.coverageRate) || 0)));
    const safeAnamnesis = {
      cardiovascular: patientForm.cardiovascular,
      diabetes: patientForm.diabetes,
      hemophilia: patientForm.hemophilia,
      pregnancy: patientForm.pregnancy,
      drugAllergies: patientForm.drugAllergies.trim().slice(0, 200),
      chronicConditions: patientForm.chronicConditions.trim().slice(0, 200),
      notes: patientForm.anamnesisNotes.trim().slice(0, 500),
    };

    setSavingPatient(true);
    try {
      if (editingPatient) {
        // Secrétaire can only update identity & insurance fields per RBAC rules
        const identityPayload: Record<string, unknown> = {
          firstName: safeFirstName,
          lastName: safeLastName,
          birthDate: patientForm.birthDate.trim().slice(0, 20),
          cin: patientForm.cin.trim().slice(0, 30),
          profession: patientForm.profession.trim().slice(0, 100),
          phone: patientForm.phone.trim().slice(0, 30),
          email: patientForm.email.trim().slice(0, 150),
          address: patientForm.address.trim().slice(0, 250),
          referringDoctor: patientForm.referringDoctor.trim().slice(0, 120),
          insuranceType: patientForm.insuranceType,
          insuranceNumber: patientForm.insuranceNumber.trim().slice(0, 60),
          coverageRate: safeCoverage,
          assignedPractitionerId:
            actualRole === 'collaborateur'
              ? editingPatient.assignedPractitionerId
              : (patientForm.assignedPractitionerId || editingPatient.assignedPractitionerId).slice(0, 128),
        };
        if (actualRole !== 'secretaire' && actualRole !== 'assistant' && permissions.canEditOdontogramAndNotes) {
          identityPayload.hasCriticalAlert = autoAlert;
          identityPayload.alertSummary = autoSummary;
          identityPayload.anamnesis = safeAnamnesis;
        }
        await saveRecord('patients', editingPatient.id, identityPayload, false);

        // Propagate identity changes across linked collections when Titulaire edits (per firestore.rules)
        if (actualRole === 'titulaire') {
          const nextFullName = `${safeFirstName} ${safeLastName}`.trim().slice(0, 150);
          const prevFullName = `${editingPatient.firstName} ${editingPatient.lastName}`.trim();
          const nextPhone = patientForm.phone.trim().slice(0, 30);
          const nameChanged = Boolean(nextFullName && nextFullName !== prevFullName);
          const phoneChanged = nextPhone !== (editingPatient.phone || '').trim();

          if (nameChanged || phoneChanged) {
            const syncTasks: Array<Promise<void>> = [];
            appointments
              .filter((a) => a.patientId === editingPatient.id)
              .forEach((a) => {
                syncTasks.push(
                  saveRecord(
                    'appointments',
                    a.id,
                    {
                      ...(nameChanged ? { patientName: nextFullName } : {}),
                      ...(phoneChanged ? { patientPhone: nextPhone } : {}),
                    },
                    false
                  )
                );
              });
            if (nameChanged) {
              treatmentPlans
                .filter((pl) => pl.patientId === editingPatient.id)
                .forEach((pl) => {
                  syncTasks.push(saveRecord('treatmentPlans', pl.id, { patientName: nextFullName }, false));
                });
              invoices
                .filter((inv) => inv.patientId === editingPatient.id)
                .forEach((inv) => {
                  syncTasks.push(saveRecord('invoices', inv.id, { patientName: nextFullName }, false));
                });
              payments
                .filter((pay) => pay.patientId === editingPatient.id)
                .forEach((pay) => {
                  syncTasks.push(saveRecord('payments', pay.id, { patientName: nextFullName }, false));
                });
              labOrders
                .filter((lo) => lo.patientId === editingPatient.id)
                .forEach((lo) => {
                  syncTasks.push(saveRecord('labOrders', lo.id, { patientName: nextFullName }, false));
                });
              medicalDocuments
                .filter((md) => md.patientId === editingPatient.id)
                .forEach((md) => {
                  syncTasks.push(saveRecord('medicalDocuments', md.id, { patientName: nextFullName }, false));
                });
            }
            recalls
              .filter((r) => r.patientId === editingPatient.id)
              .forEach((r) => {
                syncTasks.push(
                  saveRecord(
                    'recalls',
                    r.id,
                    {
                      ...(nameChanged ? { patientName: nextFullName } : {}),
                      ...(phoneChanged ? { patientPhone: nextPhone } : {}),
                    },
                    false
                  )
                );
              });
            if (syncTasks.length > 0) {
              await Promise.all(syncTasks);
            }
          }
        }

        showToast('Dossier patient mis à jour.', 'success');
      } else {
        const year = new Date().getFullYear();
        const maxSeq = patients.reduce((max, p) => {
          const m = /-(\d+)$/.exec(p.fileNumber || '');
          return m ? Math.max(max, Number(m[1])) : max;
        }, 0);
        const nextNum = String(maxSeq + 1).padStart(3, '0');
        const id = generateSafeId('pat');
        await saveRecord(
          'patients',
          id,
          {
            fileNumber: `DOS-${year}-${nextNum}`,
            firstName: safeFirstName,
            lastName: safeLastName,
            birthDate: patientForm.birthDate.trim().slice(0, 20),
            cin: patientForm.cin.trim().slice(0, 30),
            profession: patientForm.profession.trim().slice(0, 100),
            phone: patientForm.phone.trim().slice(0, 30),
            email: patientForm.email.trim().slice(0, 150),
            address: patientForm.address.trim().slice(0, 250),
            referringDoctor: patientForm.referringDoctor.trim().slice(0, 120),
            insuranceType: patientForm.insuranceType,
            insuranceNumber: patientForm.insuranceNumber.trim().slice(0, 60),
            coverageRate: safeCoverage,
            assignedPractitionerId: (patientForm.assignedPractitionerId || user.uid).slice(0, 128),
            dentitionMode: 'adulte',
            odontogram: {},
            hasCriticalAlert: autoAlert,
            alertSummary: autoSummary,
            anamnesis: safeAnamnesis,
            active: true,
            createdBy: user.uid,
          },
          true
        );
        setSelectedPatientId(id);
        showToast('Nouveau dossier patient créé.', 'success');
      }
      setShowPatientModal(false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erreur lors de l'enregistrement du dossier patient.",
        'error'
      );
    } finally {
      setSavingPatient(false);
    }
  };

  const handleUpdateOdontogramTooth = async (toothId: string, record: ToothRecord) => {
    if (!selectedPatient) return;
    try {
      const nextOdontogram = {
        ...(selectedPatient.odontogram || {}),
        [toothId]: record,
      };
      await saveRecord('patients', selectedPatient.id, { odontogram: nextOdontogram }, false);
      showToast(`Dent #${toothId} enregistrée.`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : `Impossible d'enregistrer la dent #${toothId}.`,
        'error'
      );
    }
  };

  const handleUpdateOdontogramTeethBatch = async (updates: Record<string, ToothRecord>) => {
    if (!selectedPatient) return;
    const keys = Object.keys(updates);
    if (keys.length === 0) return;
    try {
      const nextOdontogram = {
        ...(selectedPatient.odontogram || {}),
        ...updates,
      };
      await saveRecord('patients', selectedPatient.id, { odontogram: nextOdontogram }, false);
      showToast(
        keys.length > 1
          ? `${keys.length} dents mises à jour dans l'odontogramme.`
          : `Dent #${keys[0]} enregistrée.`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Impossible de mettre à jour l'odontogramme.",
        'error'
      );
    }
  };

  const handleChangeDentitionMode = async (mode: DentitionMode) => {
    if (!selectedPatient) return;
    try {
      await saveRecord('patients', selectedPatient.id, { dentitionMode: mode }, false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Impossible de changer le mode de dentition.',
        'error'
      );
    }
  };

  const handleSaveClinicalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient || !user || savingNote) return;
    const rawTooth = noteForm.tooth.trim();
    const parsedTeeth = rawTooth
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const safeFaces = noteForm.faces.trim().slice(0, 30);
    const safeActCode = noteForm.actCode.trim().slice(0, 30);
    const safeActName = noteForm.actName.trim().slice(0, 150) || 'Acte clinique';
    const safeMaterials = noteForm.materials.trim().slice(0, 200);
    const safeAmount = Math.max(0, Number(noteForm.amount) || 0);
    const safeDate = (noteForm.date || todayISO()).trim().slice(0, 30) || todayISO();
    const safeRealizationDate = (noteForm.realizationDate || '').trim().slice(0, 30);
    const safeStatus: 'En attente' | 'En cours' | 'Fini' =
      noteForm.status === 'Fini' || noteForm.status === 'En cours' ? noteForm.status : 'En attente';
    const safeParentActId = (noteForm.parentActId || '').trim().slice(0, 128);
    if (safeParentActId && !canAssignParentAct(safeParentActId, editingActId, unifiedPatientActs)) {
      showToast(
        'Impossible de rattacher cet acte en sous-acte de la ligne sélectionnée (hiérarchie invalide).',
        'error'
      );
      return;
    }
    const targetPracId =
      actualRole === 'titulaire' && noteForm.practitionerId
        ? noteForm.practitionerId
        : user.uid;
    const practitionerName = (
      staffList.find((s) => s.uid === targetPracId || s.id === targetPracId)?.displayName ||
      staffProfile?.displayName ||
      'Praticien'
    ).slice(0, 120);

    setSavingNote(true);
    try {
      await ensureCsvPatientSynced(selectedPatient.id);

      if (editingActId && editingActSource) {
        let toothField = rawTooth.slice(0, 20);
        let reportField = noteForm.report.trim().slice(0, 1000);
        if (rawTooth.length > 20) {
          toothField = rawTooth.slice(0, 20);
          reportField = `[Dents : ${rawTooth}] ${reportField}`.trim().slice(0, 1000);
        }
        const noteRef = doc(db, 'patients', selectedPatient.id, 'clinicalNotes', editingActId);
        const existingUnified = unifiedPatientActs.find((a) => a.id === editingActId);

        if (editingActSource === 'note') {
          const updatePayload: Record<string, unknown> = {
            parentActId: safeParentActId,
            date: safeDate,
            realizationDate: safeRealizationDate,
            tooth: toothField,
            faces: safeFaces,
            actCode: safeActCode,
            actName: safeActName,
            materials: safeMaterials,
            report: reportField,
            amount: safeAmount,
            status: safeStatus,
            updatedAt: serverTimestamp(),
          };
          if (actualRole === 'titulaire') {
            updatePayload.practitionerId = targetPracId;
            updatePayload.practitionerName = practitionerName;
          }
          await updateDoc(noteRef, updatePayload);
        } else {
          // Promote CSV act into Firestore clinicalNotes on edit
          const preservedReceived = existingUnified?.receivedAmount || 0;
          await setDoc(noteRef, {
            patientId: selectedPatient.id,
            parentActId: safeParentActId,
            date: safeDate,
            realizationDate: safeRealizationDate,
            practitionerId: targetPracId,
            practitionerName,
            tooth: toothField,
            faces: safeFaces,
            actCode: safeActCode,
            actName: safeActName,
            materials: safeMaterials,
            report: reportField,
            amount: safeAmount,
            status: safeStatus,
            paidAmount: preservedReceived,
            billed: Boolean(existingUnified?.billed),
            ...(existingUnified?.linkedInvoice ? { invoiceId: existingUnified.linkedInvoice.id } : {}),
            createdBy: user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          upsertCsvClinicalActOverride({
            id: editingActId,
            date: safeDate,
            realizationDate: safeRealizationDate,
            patientId: selectedPatient.id,
            patientFileNumber: selectedPatient.fileNumber,
            patientName:
              selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim(),
            actName: safeActName,
            teeth: rawTooth,
            price: safeAmount,
            receivedAmount: preservedReceived,
            remainingAmount: Math.max(0, safeAmount - preservedReceived),
            practitionerId: targetPracId,
            practitionerName,
            status: safeStatus,
            isCsvArchive: true,
          });
        }
        void touchPatientUpdatedAt(selectedPatient.id);

        // Sync single-act linked invoice if editable by Titulaire
        if (
          actualRole === 'titulaire' &&
          existingUnified?.linkedInvoice &&
          existingUnified.linkedInvoice.actId === editingActId &&
          existingUnified.linkedInvoice.status !== 'Annulée'
        ) {
          const inv = existingUnified.linkedInvoice;
          const nextInsShare = Math.round((safeAmount * Number(selectedPatient.coverageRate || 0)) / 100);
          const nextPatShare = Math.max(0, safeAmount - nextInsShare);
          const totalPaid = Number(inv.paidAmount || 0) + Number(inv.insurancePaidAmount || 0);
          const nextInvStatus: InvoiceStatus =
            totalPaid >= safeAmount - 0.01 && safeAmount > 0
              ? 'Payée'
              : totalPaid > 0.01
              ? 'Partiellement payée'
              : 'Émise';
          await saveRecord(
            'invoices',
            inv.id,
            {
              items: [
                {
                  actCode: safeActCode,
                  actName: safeActName,
                  tooth: toothField,
                  quantity: 1,
                  unitPrice: safeAmount,
                  total: safeAmount,
                },
              ],
              totalAmount: safeAmount,
              insuranceShare: nextInsShare,
              patientShare: nextPatShare,
              status: nextInvStatus,
            },
            false
          );
        }

        void logActivity({
          category: 'clinique',
          title: `Acte clinique modifié : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
          detail: `${safeActName}${toothField ? ` · Dent ${toothField}` : ''} · ${formatMAD(safeAmount)}`,
          section: 'patients',
          patientId: selectedPatient.id,
        });
        setShowNoteModal(false);
        setEditingActId(null);
        setEditingActSource(null);
        showToast('Acte clinique mis à jour.', 'success');
        return;
      }

      if (splitActPerTooth && parsedTeeth.length > 1) {
        const batch = writeBatch(db);
        const safeReport = noteForm.report.trim().slice(0, 1000);
        parsedTeeth.forEach((toothId) => {
          const noteId = generateSafeId('note');
          batch.set(doc(db, 'patients', selectedPatient.id, 'clinicalNotes', noteId), {
            patientId: selectedPatient.id,
            parentActId: safeParentActId,
            date: safeDate,
            realizationDate: safeRealizationDate,
            practitionerId: targetPracId,
            practitionerName,
            tooth: toothId.slice(0, 20),
            faces: safeFaces,
            actCode: safeActCode,
            actName: safeActName,
            materials: safeMaterials,
            report: safeReport,
            amount: safeAmount,
            status: safeStatus,
            paidAmount: 0,
            billed: false,
            createdBy: user.uid,
            createdAt: serverTimestamp(),
          });
        });
        await batch.commit();
        void touchPatientUpdatedAt(selectedPatient.id);
        void logActivity({
          category: 'clinique',
          title: `${parsedTeeth.length} ${safeParentActId ? 'sous-actes cliniques ajoutés' : 'actes cliniques ajoutés'} : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
          detail: `${safeActName} · Dents ${parsedTeeth.join(', ')}`,
          section: 'patients',
          patientId: selectedPatient.id,
        });
        setShowNoteModal(false);
        setSplitActPerTooth(false);
        showToast(
          `${parsedTeeth.length} ${safeParentActId ? 'sous-actes cliniques ajoutés' : 'actes cliniques ajoutés'} au dossier.`,
          'success'
        );
        return;
      }

      const noteId = generateSafeId('note');
      let toothField = rawTooth;
      let reportField = noteForm.report.trim();
      if (toothField.length > 20) {
        const compactSummary =
          parsedTeeth.length > 1
            ? `${parsedTeeth[0]}..${parsedTeeth[parsedTeeth.length - 1]} (${parsedTeeth.length}d)`
            : toothField;
        toothField = compactSummary.slice(0, 20);
        const prefix = `[Dents : ${parsedTeeth.join(', ')}] `;
        reportField = `${prefix}${reportField}`.trim();
      }

      await setDoc(doc(db, 'patients', selectedPatient.id, 'clinicalNotes', noteId), {
        patientId: selectedPatient.id,
        parentActId: safeParentActId,
        date: safeDate,
        realizationDate: safeRealizationDate,
        practitionerId: targetPracId,
        practitionerName,
        tooth: toothField,
        faces: safeFaces,
        actCode: safeActCode,
        actName: safeActName,
        materials: safeMaterials,
        report: reportField.slice(0, 1000),
        amount: safeAmount,
        status: safeStatus,
        paidAmount: 0,
        billed: false,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
      });
      void touchPatientUpdatedAt(selectedPatient.id);
      void logActivity({
        category: 'clinique',
        title: `${safeParentActId ? 'Sous-acte clinique ajouté' : 'Acte clinique ajouté'} : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
        detail: `${safeActName}${rawTooth ? ` · Dent ${rawTooth}` : ''}`,
        section: 'patients',
        patientId: selectedPatient.id,
      });
      setShowNoteModal(false);
      setSplitActPerTooth(false);
      showToast(
        safeParentActId ? 'Sous-acte clinique ajouté au dossier.' : 'Acte clinique ajouté au dossier.',
        'success'
      );
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Impossible d'enregistrer l'acte clinique.",
        'error'
      );
      reportFirestoreListenerError(
        error,
        editingActId ? OperationType.UPDATE : OperationType.CREATE,
        `patients/${selectedPatient.id}/clinicalNotes`
      );
    } finally {
      setSavingNote(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedPatient || !user) return;
    try {
      const dataUrl = await compressFileToSafeDataUrl(file, 1400, 840000);
      if (dataUrl.length > 880000) {
        showToast('Image trop volumineuse après compression.', 'error');
        return;
      }
      await ensureCsvPatientSynced(selectedPatient.id);
      const imgId = generateSafeId('img');
      const safeTitle = (file.name.replace(/\.[^.]+$/, '').trim() || uploadCategory).slice(0, 145);
      const safeToothRef = uploadToothRef.trim().slice(0, 30);
      await setDoc(doc(db, 'patients', selectedPatient.id, 'imaging', imgId), {
        patientId: selectedPatient.id,
        title: safeTitle,
        category: uploadCategory,
        toothRef: safeToothRef,
        date: todayISO(),
        dataUrl,
        notes: '',
        uploadedBy: user.uid,
        createdAt: serverTimestamp(),
      });
      logActivity({
        category: 'clinique',
        title: `Imagerie ajoutée : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
        detail: `${uploadCategory} · ${safeTitle}`,
        section: 'patients',
        patientId: selectedPatient.id,
      });
      showToast('Cliché importé et synchronisé.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Erreur import image.', 'error');
      reportFirestoreListenerError(
        error,
        OperationType.CREATE,
        `patients/${selectedPatient.id}/imaging`
      );
    }
    e.target.value = '';
  };

  const handleConfirmDeletePatient = async () => {
    if (!deletePatientTarget || deletingPatient) return;
    setDeletingPatient(true);
    try {
      await removeRecord('patients', deletePatientTarget.id);
      if (effectivePatientId === deletePatientTarget.id) {
        closeSelectedPatient();
      }
      void logActivity({
        category: 'patient',
        title: `Dossier patient supprimé`,
        detail: `${deletePatientTarget.firstName} ${deletePatientTarget.lastName} (${deletePatientTarget.fileNumber})`,
        section: 'patients',
      });
      setDeletePatientTarget(null);
      showToast('Dossier patient supprimé.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de supprimer ce patient.', 'error');
    } finally {
      setDeletingPatient(false);
    }
  };

  const handleSaveImagingEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient || !editImagingTarget || savingImagingEdit) return;
    if (!editImagingForm.title.trim()) {
      showToast('Veuillez saisir un libellé pour le document.', 'error');
      return;
    }
    setSavingImagingEdit(true);
    try {
      const cleanTitle = editImagingForm.title.trim().slice(0, 150);
      const cleanTooth = editImagingForm.toothRef.trim().slice(0, 30);
      const cleanNotes = editImagingForm.notes.trim().slice(0, 400);
      await updateDoc(doc(db, 'patients', selectedPatient.id, 'imaging', editImagingTarget.id), {
        title: cleanTitle,
        category: editImagingForm.category,
        toothRef: cleanTooth,
        notes: cleanNotes,
      });
      if (selectedImage?.id === editImagingTarget.id) {
        setSelectedImage({
          ...selectedImage,
          title: cleanTitle,
          category: editImagingForm.category,
          toothRef: cleanTooth || undefined,
          notes: cleanNotes || undefined,
        });
      }
      setEditImagingTarget(null);
      showToast('Document / cliché mis à jour.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de modifier ce document.', 'error');
      reportFirestoreListenerError(
        err,
        OperationType.UPDATE,
        `patients/${selectedPatient.id}/imaging/${editImagingTarget.id}`
      );
    } finally {
      setSavingImagingEdit(false);
    }
  };

  const handleConfirmDeleteImaging = async () => {
    if (!selectedPatient || !deleteImagingTarget || deletingImaging) return;
    setDeletingImaging(true);
    try {
      await deleteDoc(doc(db, 'patients', selectedPatient.id, 'imaging', deleteImagingTarget.id));
      if (selectedImage?.id === deleteImagingTarget.id) {
        setSelectedImage(null);
      }
      void logActivity({
        category: 'clinique',
        title: `Document / cliché supprimé : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
        detail: `${deleteImagingTarget.category} · ${deleteImagingTarget.title}`,
        section: 'patients',
        patientId: selectedPatient.id,
      });
      setDeleteImagingTarget(null);
      showToast('Document supprimé du dossier patient.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de supprimer ce document.', 'error');
      reportFirestoreListenerError(
        err,
        OperationType.DELETE,
        `patients/${selectedPatient.id}/imaging/${deleteImagingTarget.id}`
      );
    } finally {
      setDeletingImaging(false);
    }
  };

  const handlePrintImagingItem = (img: PatientImaging) => {
    if (!selectedPatient) return;
    setPrintableDoc({
      kind: 'care-sheet',
      title: img.title,
      subtitle: `${img.category}${img.toothRef ? ` · Dent #${img.toothRef}` : ''}`,
      date: img.date || todayISO(),
      patientName: `${selectedPatient.firstName} ${selectedPatient.lastName}`,
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName: staffProfile?.displayName || clinicSettings?.clinicName || 'Cabinet Dentaire',
      bodyText: img.notes || undefined,
      imageDataUrl: img.dataUrl,
    });
  };

  const patientPlans = useMemo(
    () => (selectedPatient ? treatmentPlans.filter((p) => p.patientId === selectedPatient.id) : []),
    [treatmentPlans, selectedPatient]
  );
  const patientInvoices = useMemo(
    () => (selectedPatient ? invoices.filter((inv) => inv.patientId === selectedPatient.id) : []),
    [invoices, selectedPatient]
  );
  const patientPayments = useMemo(
    () => (selectedPatient ? payments.filter((pay) => pay.patientId === selectedPatient.id) : []),
    [payments, selectedPatient]
  );
  const patientMedicalDocs = useMemo(
    () =>
      selectedPatient ? medicalDocuments.filter((docItem) => docItem.patientId === selectedPatient.id) : [],
    [medicalDocuments, selectedPatient]
  );
  const patientLabOrders = useMemo(
    () => (selectedPatient ? labOrders.filter((lo) => lo.patientId === selectedPatient.id) : []),
    [labOrders, selectedPatient]
  );
  const patientRecalls = useMemo(
    () => (selectedPatient ? recalls.filter((r) => r.patientId === selectedPatient.id) : []),
    [recalls, selectedPatient]
  );
  const patientClinicalActs = useMemo(
    () => (selectedPatient ? clinicalActs.filter((a) => a.patientId === selectedPatient.id) : []),
    [clinicalActs, selectedPatient]
  );

  const visiblePatientCsvActs = useMemo(() => {
    const noteIdSet = new Set(clinicalNotes.map((n) => n.id));
    return patientClinicalActs.filter((a) => !noteIdSet.has(a.id));
  }, [patientClinicalActs, clinicalNotes]);

  const unifiedPatientActs = useMemo(() => {
    if (!selectedPatient) return [];
    return buildUnifiedPatientActs({
      patient: selectedPatient,
      clinicalNotes,
      csvClinicalActs: visiblePatientCsvActs,
      invoices: patientInvoices,
      payments: patientPayments,
      fallbackPractitionerId: user?.uid || '',
    });
  }, [selectedPatient, clinicalNotes, visiblePatientCsvActs, patientInvoices, patientPayments, user]);

  const filteredPatientActs = useMemo(() => {
    const q = actsSearch.trim().toLowerCase();
    return unifiedPatientActs.filter((act) => {
      if (actsFilter === 'unpaid' && act.remainingAmount <= 0) return false;
      if (actsFilter === 'unbilled' && act.billed) return false;
      if (q) {
        const hay = `${act.actName} ${act.actCode} ${act.tooth} ${act.practitionerName} ${act.materials} ${act.report} ${act.linkedInvoice?.invoiceNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [unifiedPatientActs, actsSearch, actsFilter]);

  const hierarchicalPatientActs = useMemo(
    () => buildHierarchicalActRows(filteredPatientActs, unifiedPatientActs),
    [filteredPatientActs, unifiedPatientActs]
  );

  const eligibleParentActs = useMemo(
    () => getEligibleParentActs(editingActId, unifiedPatientActs),
    [editingActId, unifiedPatientActs]
  );

  const editingActHasChildren = useMemo(
    () =>
      Boolean(
        editingActId &&
          unifiedPatientActs.some((a) => (a.parentActId || '').trim() === editingActId)
      ),
    [editingActId, unifiedPatientActs]
  );

  const patientFinancialSummary = useMemo(() => {
    if (!selectedPatient) return null;
    return computePatientFinancialSummary({
      patient: selectedPatient,
      unifiedActs: unifiedPatientActs,
      invoices: patientInvoices,
      payments: patientPayments,
    });
  }, [selectedPatient, unifiedPatientActs, patientInvoices, patientPayments]);

  const patientActsTotals = useMemo(
    () => ({
      price: patientFinancialSummary?.actsTotal ?? 0,
      received: patientFinancialSummary?.actsReceived ?? 0,
      remaining: patientFinancialSummary?.actsRemaining ?? 0,
    }),
    [patientFinancialSummary]
  );

  const patientBalanceDue = patientFinancialSummary?.patientBalanceDue ?? 0;
  const patientInsuranceDue = patientFinancialSummary?.insuranceBalanceDue ?? 0;
  const patientTotalBilled = patientFinancialSummary?.totalBilled ?? 0;

  const patientReminderHistory = useMemo(() => {
    if (!selectedPatient) return [];
    return recalls
      .filter((r) => r.patientId === selectedPatient.id)
      .sort((a, b) =>
        (b.lastSentAt || `${b.dueDate}T00:00:00`).localeCompare(
          a.lastSentAt || `${a.dueDate}T00:00:00`
        )
      );
  }, [recalls, selectedPatient]);

  const patientWhatsAppAllMessages = useMemo(
    () => patientReminderHistory.filter((r) => r.channel === 'WhatsApp'),
    [patientReminderHistory]
  );

  const patientWhatsAppApiMessages = useMemo(
    () =>
      patientWhatsAppAllMessages.filter(
        (r) =>
          Boolean(r.providerMessageId) ||
          r.deliveryStatus === 'Envoyé' ||
          r.deliveryStatus === 'Délivré' ||
          r.deliveryStatus === 'Lu' ||
          r.deliveryStatus === 'Échec' ||
          (r.reason || '').toLowerCase().includes('api')
      ),
    [patientWhatsAppAllMessages]
  );

  const patientWhatsAppFallbackCount = Math.max(
    0,
    patientWhatsAppAllMessages.length - patientWhatsAppApiMessages.length
  );

  const displayedWhatsAppMessages = includeWaFallbackLinks
    ? patientWhatsAppAllMessages
    : patientWhatsAppApiMessages;

  useEffect(() => {
    if (!selectedPatientIdValue || activeTab !== 'messages' || !permissions.canManageRecalls) return;
    let cancelled = false;

    const syncNow = async () => {
      const ids = patientWhatsAppApiMessages
        .map((m) => m.providerMessageId || '')
        .filter((id) => Boolean(id) && !id.startsWith('wa-api-'));
      const res = await fetchWhatsAppMessageStatuses(ids);
      if (cancelled || !res) return;
      setWaStatusesRes(res);

      const rank: Record<string, number> = {
        'Non envoyé': 0,
        Envoyé: 1,
        Délivré: 2,
        Lu: 3,
        Échec: 4,
      };
      for (const msg of patientWhatsAppApiMessages) {
        if (!msg.providerMessageId) continue;
        const live = res.statuses[msg.providerMessageId];
        if (!live) continue;
        const nextDelivery: 'Envoyé' | 'Délivré' | 'Lu' | 'Échec' =
          live.status === 'read'
            ? 'Lu'
            : live.status === 'delivered'
            ? 'Délivré'
            : live.status === 'failed'
            ? 'Échec'
            : 'Envoyé';
        if (
          nextDelivery !== msg.deliveryStatus &&
          (nextDelivery === 'Échec' || (rank[nextDelivery] ?? 0) > (rank[msg.deliveryStatus] ?? 0))
        ) {
          void saveRecord('recalls', msg.id, { deliveryStatus: nextDelivery }, false).catch(() => {
            // Ignorer silencieusement si hors ligne ou lecture seule
          });
        }
      }
    };

    void syncNow();
    const timer = window.setInterval(() => {
      void syncNow();
    }, 12000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    selectedPatientIdValue,
    activeTab,
    permissions.canManageRecalls,
    patientWhatsAppApiMessages,
    saveRecord,
  ]);

  const patientUpcomingAppointments = useMemo(() => {
    if (!selectedPatient) return [];
    const today = todayISO();
    return appointments
      .filter(
        (a) =>
          a.patientId === selectedPatient.id &&
          a.date >= today &&
          a.status !== 'Annulé' &&
          a.status !== 'Terminé' &&
          a.status !== 'Absent'
      )
      .sort((a, b) => `${a.date}${a.startTime}`.localeCompare(`${b.date}${b.startTime}`));
  }, [appointments, selectedPatient]);

  const patientAppointmentHistory = useMemo(() => {
    if (!selectedPatient) return [];
    return appointments
      .filter((a) => a.patientId === selectedPatient.id)
      .sort((a, b) => `${b.date}${b.startTime}`.localeCompare(`${a.date}${a.startTime}`));
  }, [appointments, selectedPatient]);

  const handleManualReminderSend = async (
    aptId: string,
    channel: 'SMS' | 'WhatsApp' | 'Appel'
  ) => {
    const apt = appointments.find((a) => a.id === aptId);
    const actionKey = `${aptId}:${channel}`;
    if (!apt || sendingAptAction === actionKey) return;
    setSendingAptAction(actionKey);
    try {
      const ok = await sendAppointmentReminder(apt, channel, { isAuto: false });
      if (ok) {
        if (channel === 'SMS') {
          showToast(
            gatewayCapabilities.smsConfigured
              ? `Rappel SMS envoyé à ${apt.patientName}.`
              : `Messages (SMS) ouvert pour ${apt.patientName} et journalisé.`,
            'success'
          );
        } else if (channel === 'WhatsApp') {
          showToast(
            gatewayCapabilities.whatsappConfigured
              ? `Rappel WhatsApp API envoyé à ${apt.patientName}.`
              : `WhatsApp ouvert pour ${apt.patientName}.`,
            'success'
          );
        } else {
          showToast(`Appel lancé vers ${apt.patientName}.`, 'success');
        }
      } else {
        showToast("Numéro de téléphone manquant ou rôle non autorisé.", 'error');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Échec du rappel ${channel}.`, 'error');
    } finally {
      setSendingAptAction(null);
    }
  };

  const openQuotePrintPreview = (
    title: string,
    items: TreatmentPlanItem[],
    reference?: string
  ) => {
    if (!selectedPatient) return;
    const totalAmount = items.reduce(
      (s, it) => s + Math.max(0, Number(it.unitPrice || 0) * Number(it.quantity || 1) - Number(it.discount || 0)),
      0
    );
    const insuranceShare = Math.round((totalAmount * Number(selectedPatient.coverageRate || 0)) / 100);
    const patientShare = Math.max(0, totalAmount - insuranceShare);
    const practitionerName =
      staffList.find(
        (s) =>
          s.uid === selectedPatient.assignedPractitionerId ||
          s.id === selectedPatient.assignedPractitionerId
      )?.displayName ||
      staffProfile?.displayName ||
      'Praticien';

    setPrintableDoc({
      kind: 'quote',
      title: 'Devis Récapitulatif & Plan de Traitement',
      subtitle: title,
      reference: reference || `APERCU-${todayISO()}`,
      date: todayISO(),
      patientName: selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim(),
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName,
      items: items.map((it) => ({
        label: `${it.phase} — ${it.actName}${it.faces ? ` (${it.faces})` : ''}`,
        tooth: it.tooth,
        qty: it.quantity,
        unitPrice: it.unitPrice,
        total: Math.max(0, Number(it.unitPrice || 0) * Number(it.quantity || 1) - Number(it.discount || 0)),
      })),
      totalAmount,
      insuranceShare,
      patientShare,
      consentText:
        'Je déclare avoir été informé(e) des alternatives thérapeutiques, des délais et des honoraires prévisionnels exposés dans le présent devis. Validité du devis : 60 jours.',
    });
  };

  const handleSaveAndPrintOdontogramQuote = async (payload: {
    title: string;
    items: TreatmentPlanItem[];
  }) => {
    if (!selectedPatient || !user) return;
    try {
      const qNum = await incrementCounter('quoteCounter');
      const quoteNumber = `DEV-${new Date().getFullYear()}-${String(qNum).padStart(3, '0')}`;
      const planId = generateSafeId('plan');

      // Respect Firestore RBAC: collaborateur must assign their own practitionerId
      const practitionerId =
        actualRole === 'collaborateur'
          ? user.uid
          : selectedPatient.assignedPractitionerId || user.uid;
      const practitionerName =
        staffList.find((s) => s.uid === practitionerId || s.id === practitionerId)?.displayName ||
        staffProfile?.displayName ||
        'Praticien';

      const safeItems = payload.items.slice(0, 40);
      const totalAmount = safeItems.reduce(
        (s, it) => s + Math.max(0, Number(it.unitPrice || 0) * Number(it.quantity || 1) - Number(it.discount || 0)),
        0
      );
      const insuranceEstimated = Math.round(
        (totalAmount * Number(selectedPatient.coverageRate || 0)) / 100
      );

      await saveRecord(
        'treatmentPlans',
        planId,
        {
          quoteNumber,
          patientId: selectedPatient.id,
          patientName:
            selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim(),
          practitionerId,
          practitionerName: practitionerName.slice(0, 120),
          title: payload.title.trim().slice(0, 175) || 'Devis Odontogramme',
          isAlternative: false,
          status: 'Imprimé',
          items: safeItems,
          totalAmount,
          insuranceEstimated,
          consentSigned: false,
          lockedVersion: false,
          createdBy: user.uid,
        },
        true
      );

      void logActivity({
        category: 'facturation',
        title: `Devis récapitulatif créé : ${quoteNumber}`,
        detail: `${selectedPatient.firstName} ${selectedPatient.lastName} · ${safeItems.length} dent(s) · ${formatMAD(totalAmount)}`,
        section: 'patients',
        patientId: selectedPatient.id,
      });

      setQuoteTeeth(null);
      openQuotePrintPreview(payload.title, safeItems, quoteNumber);
      showToast(`Devis ${quoteNumber} enregistré et prêt à imprimer.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la création du devis.', 'error');
      throw err;
    }
  };

  const handlePrintInvoice = (inv: Invoice) => {
    if (!selectedPatient) return;
    setPrintableDoc({
      kind: 'invoice',
      title: "Facture / Note d'Honoraires",
      reference: inv.invoiceNumber,
      date: inv.issueDate,
      patientName: inv.patientName,
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: inv.insuranceType || `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName: inv.practitionerName || staffProfile?.displayName || 'Praticien',
      items: (inv.items || []).map((it) => ({
        label: it.actName,
        tooth: it.tooth,
        qty: it.quantity,
        unitPrice: it.unitPrice,
        total: it.total,
      })),
      totalAmount: inv.totalAmount,
      insuranceShare: inv.insuranceShare,
      patientShare: inv.patientShare,
      paidAmount: Number(inv.paidAmount || 0) + Number(inv.insurancePaidAmount || 0),
    });
  };

  type UnifiedActRow = (typeof unifiedPatientActs)[number];

  const openEditActModal = (act: UnifiedActRow) => {
    setEditingActId(act.id);
    setEditingActSource(act.source);
    setEditingActCreatedBy(act.createdBy);
    setSplitActPerTooth(false);
    setNoteForm({
      parentActId: act.parentActId || '',
      date: act.date || todayISO(),
      realizationDate: act.realizationDate || act.date || todayISO(),
      tooth: act.tooth || '',
      faces: act.faces || '',
      actName: act.actName || '',
      actCode: act.actCode || '',
      materials: act.materials || '',
      report: act.report || '',
      amount: act.price,
      status:
        act.status === 'Fini' || act.status === 'En cours' ? act.status : 'En attente',
      practitionerId: act.practitionerId || user?.uid || '',
    });
    setShowNoteModal(true);
  };

  const openAddSubActModal = (parentAct: UnifiedActRow) => {
    if (!selectedPatient) return;
    const defaultAct = actsCatalog[0];
    setEditingActId(null);
    setEditingActSource(null);
    setEditingActCreatedBy('');
    setSplitActPerTooth(false);
    setNoteForm({
      parentActId: parentAct.id,
      date: todayISO(),
      realizationDate: todayISO(),
      tooth: parentAct.tooth || '',
      faces: '',
      actName: defaultAct?.name || 'Consultation & Bilan complet',
      actCode: defaultAct?.code || 'C01',
      materials: '',
      report: '',
      amount: defaultAct?.defaultPrice || 300,
      status: 'En attente',
      practitionerId:
        parentAct.practitionerId || user?.uid || selectedPatient.assignedPractitionerId || '',
    });
    setShowNoteModal(true);
  };

  const openPayActModal = (act: UnifiedActRow) => {
    if (!selectedPatient || !permissions.canCreateInvoicesAndPayments) return;
    const defaultAmt =
      act.remainingAmount > 0 ? act.remainingAmount : act.price > 0 ? act.price : 0;
    setPayActTarget({
      id: act.id,
      source: act.source,
      actCode: act.actCode,
      actName: act.actName,
      tooth: act.tooth,
      faces: act.faces,
      date: act.date,
      realizationDate: act.realizationDate,
      practitionerId: act.practitionerId,
      practitionerName: act.practitionerName,
      materials: act.materials,
      report: act.report,
      price: act.price,
      receivedAmount: act.receivedAmount,
      remainingAmount: act.remainingAmount,
      status: act.status,
      linkedInvoice: act.linkedInvoice,
      createdBy: act.createdBy,
    });
    setActPayForm({
      amount: defaultAmt,
      method: 'Espèces',
      payerType: 'Patient',
      isAdvance: false,
      date: todayISO(),
      chequeNumber: '',
      bankName: '',
      chequeDepositDate: todayISO(),
      notes: '',
      printReceiptAfter: false,
    });
  };

  const handleConfirmDeleteAct = async () => {
    if (!selectedPatient || !deleteActTarget || deletingAct) return;
    setDeletingAct(true);
    try {
      const childNotesToDetach = clinicalNotes.filter(
        (n) =>
          (n.parentActId || '') === deleteActTarget.id &&
          (actualRole === 'titulaire' ||
            (actualRole === 'collaborateur' &&
              (n.createdBy === user?.uid ||
                selectedPatient.assignedPractitionerId === user?.uid)))
      );
      if (childNotesToDetach.length > 0) {
        await Promise.all(
          childNotesToDetach.map((child) =>
            updateDoc(doc(db, 'patients', selectedPatient.id, 'clinicalNotes', child.id), {
              parentActId: '',
              updatedAt: serverTimestamp(),
            })
          )
        );
      }
      if (deleteActTarget.source === 'note') {
        await deleteDoc(
          doc(db, 'patients', selectedPatient.id, 'clinicalNotes', deleteActTarget.id)
        );
      }
      if (deleteActTarget.isCsvOrigin) {
        markCsvClinicalActDeleted(deleteActTarget.id);
      }
      if (deleteActTarget.source === 'note' || childNotesToDetach.length > 0) {
        void touchPatientUpdatedAt(selectedPatient.id);
      }
      void logActivity({
        category: 'clinique',
        title: `Acte supprimé : ${selectedPatient.firstName} ${selectedPatient.lastName}`,
        detail: `${deleteActTarget.actName}${deleteActTarget.tooth ? ` · Dent ${deleteActTarget.tooth}` : ''}`,
        section: 'patients',
        patientId: selectedPatient.id,
      });
      setDeleteActTarget(null);
      showToast('Acte clinique supprimé du dossier.', 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Impossible de supprimer l'acte clinique.",
        'error'
      );
      reportFirestoreListenerError(
        err,
        OperationType.DELETE,
        `patients/${selectedPatient.id}/clinicalNotes/${deleteActTarget.id}`
      );
    } finally {
      setDeletingAct(false);
    }
  };

  const handleConfirmMarkActFini = async () => {
    if (!selectedPatient || !user || !confirmFinishActTarget || confirmingFinishAct) return;
    setConfirmingFinishAct(true);
    try {
      await ensureCsvPatientSynced(selectedPatient.id);
      const noteRef = doc(db, 'patients', selectedPatient.id, 'clinicalNotes', confirmFinishActTarget.id);
      if (confirmFinishActTarget.source === 'note') {
        await updateDoc(noteRef, {
          status: 'Fini',
          updatedAt: serverTimestamp(),
        });
      } else {
        const patName = (
          selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
        ).slice(0, 150);
        const pracId =
          staffList.some((s) => s.uid === confirmFinishActTarget.practitionerId)
            ? confirmFinishActTarget.practitionerId
            : selectedPatient.assignedPractitionerId || user.uid;
        const pracName = (
          confirmFinishActTarget.practitionerName ||
          staffList.find((s) => s.uid === pracId)?.displayName ||
          staffProfile?.displayName ||
          'Praticien'
        ).slice(0, 120);
        await setDoc(noteRef, {
          patientId: selectedPatient.id,
          date: (confirmFinishActTarget.date || todayISO()).slice(0, 30),
          realizationDate: (confirmFinishActTarget.realizationDate || todayISO()).slice(0, 30),
          practitionerId: pracId,
          practitionerName: pracName,
          tooth: (confirmFinishActTarget.tooth || '').slice(0, 20),
          faces: (confirmFinishActTarget.faces || '').slice(0, 30),
          actCode: (confirmFinishActTarget.actCode || '').slice(0, 30),
          actName: confirmFinishActTarget.actName.slice(0, 150) || 'Acte clinique',
          materials: (confirmFinishActTarget.materials || '').slice(0, 200),
          report: (confirmFinishActTarget.report || '').slice(0, 1000),
          amount: Math.max(0, confirmFinishActTarget.price),
          status: 'Fini',
          paidAmount: Math.max(0, confirmFinishActTarget.receivedAmount),
          invoiceId: confirmFinishActTarget.linkedInvoice?.id || '',
          billed: Boolean(confirmFinishActTarget.linkedInvoice || confirmFinishActTarget.receivedAmount > 0),
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        upsertCsvClinicalActOverride({
          id: confirmFinishActTarget.id,
          date: confirmFinishActTarget.date || todayISO(),
          realizationDate: confirmFinishActTarget.realizationDate || todayISO(),
          patientId: selectedPatient.id,
          patientFileNumber: selectedPatient.fileNumber,
          patientName: patName,
          actName: confirmFinishActTarget.actName,
          teeth: confirmFinishActTarget.tooth,
          price: confirmFinishActTarget.price,
          receivedAmount: confirmFinishActTarget.receivedAmount,
          remainingAmount: confirmFinishActTarget.remainingAmount,
          practitionerId: pracId,
          practitionerName: pracName,
          status: 'Fini',
          isCsvArchive: true,
        });
      }
      void touchPatientUpdatedAt(selectedPatient.id);
      setConfirmFinishActTarget(null);
      showToast('Acte confirmé comme terminé (Fini).', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Impossible de confirmer l'acte.", 'error');
    } finally {
      setConfirmingFinishAct(false);
    }
  };

  const handleCreateAndPrintInvoiceForAct = async (act: UnifiedActRow) => {
    if (!selectedPatient || !user || busyActId === act.id) return;
    if (act.linkedInvoice) {
      handlePrintInvoice(act.linkedInvoice);
      return;
    }
    if (!permissions.canCreateInvoicesAndPayments) {
      showToast('Création de facture réservée au Praticien Titulaire ou au Secrétariat.', 'error');
      return;
    }

    setBusyActId(act.id);
    try {
      await ensureCsvPatientSynced(selectedPatient.id);
      const invNum = await incrementCounter('invoiceCounter');
      const invoiceId = generateSafeId('inv');
      const invoiceNumber = `FAC-${new Date().getFullYear()}-${String(invNum).padStart(3, '0')}`;
      const total = Math.max(0, Number(act.price || 0));
      const insuranceShare = Math.round((total * Number(selectedPatient.coverageRate || 0)) / 100);
      const patientShare = Math.max(0, total - insuranceShare);
      const paidAmount = Math.min(total, Math.max(0, Number(act.receivedAmount || 0)));
      const invStatus: InvoiceStatus =
        total > 0 && paidAmount >= total - 0.01
          ? 'Payée'
          : paidAmount > 0.01
          ? 'Partiellement payée'
          : 'Émise';
      const patName = (
        selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
      ).slice(0, 150);
      const pracId =
        staffList.some((s) => s.uid === act.practitionerId)
          ? act.practitionerId
          : selectedPatient.assignedPractitionerId || user.uid;
      const pracName = (
        act.practitionerName ||
        staffList.find((s) => s.uid === pracId)?.displayName ||
        staffProfile?.displayName ||
        'Praticien'
      ).slice(0, 120);
      const issueDate = todayISO();
      const itemLabel = act.faces ? `${act.actName} (${act.faces})` : act.actName;
      const items = [
        {
          actCode: (act.actCode || 'ACT').slice(0, 30),
          actName: itemLabel.slice(0, 150),
          tooth: (act.tooth || '').slice(0, 20),
          quantity: 1,
          unitPrice: total,
          total,
        },
      ];

      await saveRecord(
        'invoices',
        invoiceId,
        {
          invoiceNumber,
          patientId: selectedPatient.id,
          patientName: patName,
          practitionerId: pracId,
          practitionerName: pracName,
          planId: '',
          actId: act.id,
          issueDate,
          dueDate: addDaysISO(issueDate, 15),
          items,
          totalAmount: total,
          insuranceType: selectedPatient.insuranceType,
          insuranceShare,
          patientShare,
          paidAmount,
          insurancePaidAmount: 0,
          status: invStatus,
          insuranceClaimStatus:
            selectedPatient.insuranceType && selectedPatient.insuranceType !== 'Aucune'
              ? 'Dossier déposé'
              : 'Aucune',
          createdBy: user.uid,
        },
        true
      );

      const noteRef = doc(db, 'patients', selectedPatient.id, 'clinicalNotes', act.id);
      if (act.source === 'note') {
        await updateDoc(noteRef, {
          billed: true,
          invoiceId,
          paidAmount,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(noteRef, {
          patientId: selectedPatient.id,
          date: (act.date || issueDate).slice(0, 30),
          realizationDate: (act.realizationDate || '').slice(0, 30),
          practitionerId: pracId,
          practitionerName: pracName,
          tooth: (act.tooth || '').slice(0, 20),
          faces: (act.faces || '').slice(0, 30),
          actCode: (act.actCode || '').slice(0, 30),
          actName: act.actName.slice(0, 150) || 'Acte clinique',
          materials: (act.materials || '').slice(0, 200),
          report: (act.report || '').slice(0, 1000),
          amount: total,
          status:
            act.status === 'Fini' || act.status === 'En cours' ? act.status : 'En attente',
          paidAmount,
          invoiceId,
          billed: true,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        upsertCsvClinicalActOverride({
          id: act.id,
          date: (act.date || issueDate).slice(0, 30),
          realizationDate: (act.realizationDate || '').slice(0, 30),
          patientId: selectedPatient.id,
          patientFileNumber: selectedPatient.fileNumber,
          patientName: patName,
          actName: act.actName,
          teeth: act.tooth,
          price: total,
          receivedAmount: paidAmount,
          remainingAmount: Math.max(0, total - paidAmount),
          practitionerId: pracId,
          practitionerName: pracName,
          status:
            act.status === 'Fini' || act.status === 'En cours' ? act.status : 'En attente',
          isCsvArchive: true,
        });
      }
      void touchPatientUpdatedAt(selectedPatient.id);

      showToast(`Facture ${invoiceNumber} créée et prête à imprimer.`, 'success');
      setPrintableDoc({
        kind: 'invoice',
        title: "Facture / Note d'Honoraires",
        reference: invoiceNumber,
        date: issueDate,
        patientName: patName,
        patientCin: selectedPatient.cin,
        patientPhone: selectedPatient.phone,
        patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
        patientInsuranceNumber: selectedPatient.insuranceNumber,
        practitionerName: pracName,
        items: items.map((it) => ({
          label: it.actName,
          tooth: it.tooth,
          qty: it.quantity,
          unitPrice: it.unitPrice,
          total: it.total,
        })),
        totalAmount: total,
        insuranceShare,
        patientShare,
        paidAmount,
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Impossible de créer la facture pour cet acte.',
        'error'
      );
    } finally {
      setBusyActId(null);
    }
  };

  const handleSaveActPayment = async (e: React.FormEvent, forcePrintReceipt = false) => {
    e.preventDefault();
    if (!selectedPatient || !user || !payActTarget || savingActPayment) return;
    const amt = Number(actPayForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Veuillez saisir un montant encaissé supérieur à 0 MAD.', 'error');
      return;
    }

    setSavingActPayment(true);
    try {
      await ensureCsvPatientSynced(selectedPatient.id);
      const patName = (
        selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
      ).slice(0, 150);
      const pracId =
        staffList.some((s) => s.uid === payActTarget.practitionerId)
          ? payActTarget.practitionerId
          : selectedPatient.assignedPractitionerId || user.uid;
      const pracName = (
        payActTarget.practitionerName ||
        staffList.find((s) => s.uid === pracId)?.displayName ||
        staffProfile?.displayName ||
        'Praticien'
      ).slice(0, 120);
      const payDate = (actPayForm.date || todayISO()).slice(0, 20);

      let targetInvoice = payActTarget.linkedInvoice;
      let targetInvoiceId = targetInvoice?.id || '';

      if (targetInvoice && targetInvoiceId.startsWith('csv_inv_')) {
        await ensureCsvInvoiceSynced(targetInvoiceId);
      }

      if (!targetInvoice) {
        const invNum = await incrementCounter('invoiceCounter');
        targetInvoiceId = generateSafeId('inv');
        const invoiceNumber = `FAC-${new Date().getFullYear()}-${String(invNum).padStart(3, '0')}`;
        const invTotal = Math.max(payActTarget.price, payActTarget.receivedAmount + amt);
        const insShare = Math.round((invTotal * Number(selectedPatient.coverageRate || 0)) / 100);
        const patShare = Math.max(0, invTotal - insShare);
        const basePaid = Math.min(invTotal, Math.max(0, payActTarget.receivedAmount));
        const initStatus: InvoiceStatus =
          invTotal > 0 && basePaid >= invTotal - 0.01
            ? 'Payée'
            : basePaid > 0.01
            ? 'Partiellement payée'
            : 'Émise';
        const itemLabel = payActTarget.faces
          ? `${payActTarget.actName} (${payActTarget.faces})`
          : payActTarget.actName;
        const newInvPayload = {
          invoiceNumber,
          patientId: selectedPatient.id,
          patientName: patName,
          practitionerId: pracId,
          practitionerName: pracName,
          planId: '',
          actId: payActTarget.id,
          issueDate: payDate,
          dueDate: addDaysISO(payDate, 15),
          items: [
            {
              actCode: (payActTarget.actCode || 'ACT').slice(0, 30),
              actName: itemLabel.slice(0, 150),
              tooth: (payActTarget.tooth || '').slice(0, 20),
              quantity: 1,
              unitPrice: invTotal,
              total: invTotal,
            },
          ],
          totalAmount: invTotal,
          insuranceType: selectedPatient.insuranceType,
          insuranceShare: insShare,
          patientShare: patShare,
          paidAmount: basePaid,
          insurancePaidAmount: 0,
          status: initStatus,
          insuranceClaimStatus:
            selectedPatient.insuranceType && selectedPatient.insuranceType !== 'Aucune'
              ? ('Dossier déposé' as const)
              : ('Aucune' as const),
          createdBy: user.uid,
        };
        await saveRecord('invoices', targetInvoiceId, newInvPayload, true);
        targetInvoice = { id: targetInvoiceId, ...newInvPayload };
      }

      const recNum = await incrementCounter('receiptCounter');
      const receiptNumber = `REC-${new Date().getFullYear()}-${String(recNum).padStart(3, '0')}`;
      const newReceivedTotal = payActTarget.receivedAmount + amt;
      const nextActRemaining = Math.max(0, payActTarget.price - newReceivedTotal);

      await saveRecord(
        'payments',
        generateSafeId('pay'),
        {
          receiptNumber,
          invoiceId: targetInvoiceId,
          patientId: selectedPatient.id,
          patientName: patName,
          practitionerId: pracId,
          practitionerName: pracName,
          date: payDate,
          amount: amt,
          method: actPayForm.method,
          payerType: actPayForm.payerType,
          isAdvance: actPayForm.isAdvance,
          chequeNumber:
            actPayForm.method === 'Chèque' ? actPayForm.chequeNumber.trim().slice(0, 60) : '',
          bankName:
            actPayForm.method === 'Chèque' ? actPayForm.bankName.trim().slice(0, 80) : '',
          chequeDepositDate:
            actPayForm.method === 'Chèque' ? actPayForm.chequeDepositDate : '',
          actCode: (payActTarget.actCode || '').slice(0, 30),
          actName: payActTarget.actName.slice(0, 150),
          actFees: Math.max(0, payActTarget.price),
          previousPayment: Math.max(0, payActTarget.receivedAmount),
          remainingBalance: nextActRemaining,
          actIdRef: payActTarget.id.slice(0, 128),
          notes: actPayForm.notes.trim().slice(0, 250),
          createdBy: user.uid,
        },
        true
      );

      const nextInvPaid =
        actPayForm.payerType === 'Patient'
          ? Number(targetInvoice.paidAmount || 0) + amt
          : Number(targetInvoice.paidAmount || 0);
      const nextInvInsPaid =
        actPayForm.payerType === 'Mutuelle'
          ? Number(targetInvoice.insurancePaidAmount || 0) + amt
          : Number(targetInvoice.insurancePaidAmount || 0);
      const invTotalPaid = nextInvPaid + nextInvInsPaid;
      const nextInvStatus: InvoiceStatus =
        invTotalPaid >= Number(targetInvoice.totalAmount || 0) - 0.01
          ? 'Payée'
          : invTotalPaid > 0.01
          ? 'Partiellement payée'
          : targetInvoice.status;
      const nextClaimStatus =
        actPayForm.payerType === 'Mutuelle'
          ? nextInvInsPaid >= Number(targetInvoice.insuranceShare || 0) - 0.01
            ? 'Remboursée'
            : 'En attente remboursement'
          : targetInvoice.insuranceClaimStatus || 'Aucune';

      await saveRecord(
        'invoices',
        targetInvoiceId,
        {
          paidAmount: nextInvPaid,
          insurancePaidAmount: nextInvInsPaid,
          status: nextInvStatus,
          insuranceClaimStatus: nextClaimStatus,
        },
        false
      );

      const noteRef = doc(db, 'patients', selectedPatient.id, 'clinicalNotes', payActTarget.id);
      if (payActTarget.source === 'note') {
        const notePatch: Record<string, unknown> = {
          paidAmount: newReceivedTotal,
          billed: true,
          invoiceId: targetInvoiceId,
          updatedAt: serverTimestamp(),
        };
        if (
          (actualRole === 'titulaire' || actualRole === 'secretaire') &&
          nextActRemaining <= 0 &&
          payActTarget.price > 0
        ) {
          notePatch.status = 'Fini';
        }
        await updateDoc(noteRef, notePatch);
      } else {
        const nextStatus =
          nextActRemaining <= 0 && payActTarget.price > 0
            ? 'Fini'
            : payActTarget.status === 'Fini' || payActTarget.status === 'En cours'
            ? payActTarget.status
            : 'En cours';
        await setDoc(noteRef, {
          patientId: selectedPatient.id,
          date: (payActTarget.date || payDate).slice(0, 30),
          realizationDate: (payActTarget.realizationDate || payDate).slice(0, 30),
          practitionerId: pracId,
          practitionerName: pracName,
          tooth: (payActTarget.tooth || '').slice(0, 20),
          faces: (payActTarget.faces || '').slice(0, 30),
          actCode: (payActTarget.actCode || '').slice(0, 30),
          actName: payActTarget.actName.slice(0, 150) || 'Acte clinique',
          materials: (payActTarget.materials || '').slice(0, 200),
          report: (payActTarget.report || '').slice(0, 1000),
          amount: Math.max(0, payActTarget.price),
          status: nextStatus,
          paidAmount: newReceivedTotal,
          invoiceId: targetInvoiceId,
          billed: true,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        upsertCsvClinicalActOverride({
          id: payActTarget.id,
          date: payActTarget.date || payDate,
          realizationDate: payActTarget.realizationDate || payDate,
          patientId: selectedPatient.id,
          patientFileNumber: selectedPatient.fileNumber,
          patientName: patName,
          actName: payActTarget.actName,
          teeth: payActTarget.tooth,
          price: payActTarget.price,
          receivedAmount: newReceivedTotal,
          remainingAmount: nextActRemaining,
          practitionerId: pracId,
          practitionerName: pracName,
          status: nextStatus,
          isCsvArchive: true,
        });
      }
      void touchPatientUpdatedAt(selectedPatient.id);

      const shouldPrint = forcePrintReceipt || actPayForm.printReceiptAfter;
      const receiptSubtitle = `${payActTarget.actCode ? `${payActTarget.actCode} — ` : ''}${payActTarget.actName}${payActTarget.tooth ? ` (Dent #${payActTarget.tooth})` : ''}`;
      const receiptMethodLabel = `${actPayForm.method}${actPayForm.chequeNumber ? ` N° ${actPayForm.chequeNumber}` : ''}`;
      const receiptNotes = actPayForm.notes.trim() || `Paiement enregistré pour : ${payActTarget.actName}`;
      const totalFees = payActTarget.price;

      setPayActTarget(null);
      showToast(`Paiement de ${formatMAD(amt)} enregistré (${receiptNumber}).`, 'success');

      if (shouldPrint) {
        setPrintableDoc({
          kind: 'receipt',
          title: 'Reçu de Paiement',
          subtitle: receiptSubtitle,
          reference: receiptNumber,
          date: payDate,
          patientName: patName,
          patientCin: selectedPatient.cin,
          patientPhone: selectedPatient.phone,
          patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
          patientInsuranceNumber: selectedPatient.insuranceNumber,
          practitionerName: pracName,
          totalAmount: totalFees > 0 ? totalFees : amt,
          paidAmount: amt,
          paymentMethod: receiptMethodLabel,
          bodyText: receiptNotes,
        });
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erreur lors de l'enregistrement du paiement.",
        'error'
      );
    } finally {
      setSavingActPayment(false);
    }
  };

  const openEditPatientPaymentModal = (pay: Payment) => {
    if (!permissions.canCreateInvoicesAndPayments) return;
    setPayActTarget(null);
    setEditingPatientPayment(pay);
    setEditPatientPayForm({
      amount: Number(pay.amount || 0),
      method: pay.method || 'Espèces',
      payerType: pay.payerType === 'Mutuelle' ? 'Mutuelle' : 'Patient',
      isAdvance: Boolean(pay.isAdvance),
      date: pay.date || todayISO(),
      chequeNumber: pay.chequeNumber || '',
      bankName: pay.bankName || '',
      chequeDepositDate: pay.chequeDepositDate || '',
      notes: pay.notes || '',
    });
  };

  const printPatientPaymentReceipt = (pay: Payment) => {
    if (!selectedPatient) return;
    const linkedInv = invoices.find((i) => i.id === pay.invoiceId);
    const linkedPrac = staffList.find(
      (s) => s.uid === pay.practitionerId || s.id === pay.practitionerId
    );
    setPrintableDoc({
      kind: 'receipt',
      title: 'Reçu de Paiement',
      subtitle: pay.actName ? `${pay.actCode ? `${pay.actCode} — ` : ''}${pay.actName}` : undefined,
      reference: pay.receiptNumber,
      date: pay.date || todayISO(),
      patientName:
        pay.patientName ||
        selectedPatient.fullName ||
        `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim(),
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName:
        pay.practitionerName ||
        linkedInv?.practitionerName ||
        linkedPrac?.displayName ||
        staffProfile?.displayName ||
        clinicSettings?.clinicName ||
        'Praticien',
      totalAmount: pay.actFees && pay.actFees > 0 ? pay.actFees : pay.amount,
      paidAmount: pay.amount,
      paymentMethod: `${pay.rawMethod || pay.method}${pay.chequeNumber ? ` N° ${pay.chequeNumber}` : ''}`,
      bodyText: pay.notes || 'Paiement reçu avec remerciements.',
    });
  };

  const handleSaveEditPatientPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !selectedPatient ||
      !user ||
      !editingPatientPayment ||
      !permissions.canCreateInvoicesAndPayments ||
      savingPatientPaymentEdit
    ) {
      return;
    }

    const amt = Number(editPatientPayForm.amount);
    const validationError = validatePaymentEditAmount(amt, Number(editingPatientPayment.amount || 0));
    if (validationError) {
      showToast(validationError, 'error');
      return;
    }

    setSavingPatientPaymentEdit(true);
    try {
      await ensureCsvPatientSynced(selectedPatient.id);

      const linkedInv =
        patientInvoices.find((inv) => inv.id === editingPatientPayment.invoiceId) ||
        (editingPatientPayment.invoiceId?.startsWith('csv_inv_ref_')
          ? patientInvoices.find((inv) => inv.status !== 'Annulée')
          : undefined) ||
        null;

      const linkedUnifiedAct = editingPatientPayment.actIdRef
        ? unifiedPatientActs.find((a) => a.id === editingPatientPayment.actIdRef) || null
        : null;

      const linkedPlan = linkedInv?.planId
        ? treatmentPlans.find((pl) => pl.id === linkedInv.planId) || null
        : null;

      const reconciliation = computePaymentReconciliation({
        oldPayment: editingPatientPayment,
        input: {
          ...editPatientPayForm,
          amount: amt,
        },
        linkedInvoice: linkedInv,
        linkedAct: linkedUnifiedAct
          ? {
              id: linkedUnifiedAct.id,
              price: linkedUnifiedAct.price,
              receivedAmount: linkedUnifiedAct.receivedAmount,
              status: linkedUnifiedAct.status,
              source: linkedUnifiedAct.source,
            }
          : null,
        linkedPlanStatus: linkedPlan?.status || null,
        fallbackDate: todayISO(),
      });

      await saveRecord('payments', editingPatientPayment.id, reconciliation.paymentPatch, false);

      if (linkedInv && reconciliation.invoicePatch) {
        if (linkedInv.id.startsWith('csv_inv_') && !linkedInv.id.startsWith('csv_inv_auto_')) {
          await ensureCsvInvoiceSynced(linkedInv.id);
        }
        await saveRecord('invoices', linkedInv.id, reconciliation.invoicePatch, false);
      }

      if (linkedPlan && reconciliation.nextPlanStatus) {
        await saveRecord('treatmentPlans', linkedPlan.id, { status: reconciliation.nextPlanStatus }, false);
      }

      if (
        editingPatientPayment.actIdRef &&
        reconciliation.nextActReceived !== null &&
        reconciliation.nextActRemaining !== null
      ) {
        const noteRef = doc(
          db,
          'patients',
          selectedPatient.id,
          'clinicalNotes',
          editingPatientPayment.actIdRef
        );
        const noteSnap = await getDoc(noteRef);
        const nextActStatus = reconciliation.nextActStatus || 'En cours';

        if (noteSnap.exists()) {
          await updateDoc(noteRef, {
            paidAmount: reconciliation.nextActReceived,
            status: nextActStatus,
            billed: Boolean(linkedInv || reconciliation.nextActReceived > 0),
            ...(linkedInv ? { invoiceId: linkedInv.id } : {}),
            updatedAt: serverTimestamp(),
          });
        } else if (linkedUnifiedAct && linkedUnifiedAct.isCsvOrigin) {
          const patName = (
            selectedPatient.fullName ||
            `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
          ).slice(0, 150);
          const pracId =
            staffList.some((s) => s.uid === linkedUnifiedAct.practitionerId)
              ? linkedUnifiedAct.practitionerId
              : selectedPatient.assignedPractitionerId || user.uid;
          const pracName = (
            linkedUnifiedAct.practitionerName ||
            staffList.find((s) => s.uid === pracId)?.displayName ||
            staffProfile?.displayName ||
            'Praticien'
          ).slice(0, 120);
          await setDoc(noteRef, {
            patientId: selectedPatient.id,
            date: (linkedUnifiedAct.date || todayISO()).slice(0, 30),
            realizationDate: (linkedUnifiedAct.realizationDate || todayISO()).slice(0, 30),
            practitionerId: pracId,
            practitionerName: pracName,
            tooth: (linkedUnifiedAct.tooth || '').slice(0, 20),
            faces: (linkedUnifiedAct.faces || '').slice(0, 30),
            actCode: (linkedUnifiedAct.actCode || '').slice(0, 30),
            actName: linkedUnifiedAct.actName.slice(0, 150) || 'Acte clinique',
            materials: (linkedUnifiedAct.materials || '').slice(0, 200),
            report: (linkedUnifiedAct.report || '').slice(0, 1000),
            amount: Math.max(0, linkedUnifiedAct.price),
            status: nextActStatus,
            paidAmount: reconciliation.nextActReceived,
            invoiceId: linkedInv?.id || '',
            billed: Boolean(linkedInv || reconciliation.nextActReceived > 0),
            createdBy: user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        if (linkedUnifiedAct && linkedUnifiedAct.isCsvOrigin) {
          const patName = (
            selectedPatient.fullName ||
            `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
          ).slice(0, 150);
          upsertCsvClinicalActOverride({
            id: linkedUnifiedAct.id,
            date: linkedUnifiedAct.date || todayISO(),
            realizationDate: linkedUnifiedAct.realizationDate || todayISO(),
            patientId: selectedPatient.id,
            patientFileNumber: selectedPatient.fileNumber,
            patientName: patName,
            actName: linkedUnifiedAct.actName,
            teeth: linkedUnifiedAct.tooth,
            price: linkedUnifiedAct.price,
            receivedAmount: reconciliation.nextActReceived,
            remainingAmount: reconciliation.nextActRemaining,
            practitionerId: linkedUnifiedAct.practitionerId,
            practitionerName: linkedUnifiedAct.practitionerName,
            status: nextActStatus,
            isCsvArchive: true,
          });
        }
      }
      void touchPatientUpdatedAt(selectedPatient.id);

      const closedId = editingPatientPayment.receiptNumber;
      setEditingPatientPayment(null);
      showToast(`Paiement ${closedId} mis à jour et soldes recalculés.`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Erreur lors de la modification du paiement.',
        'error'
      );
    } finally {
      setSavingPatientPaymentEdit(false);
    }
  };

  const handleConfirmDeletePatientPayment = async () => {
    if (
      !selectedPatient ||
      !confirmDeletePatientPayment ||
      actualRole !== 'titulaire' ||
      deletingPatientPayment
    ) {
      return;
    }

    const pay = confirmDeletePatientPayment;
    setDeletingPatientPayment(true);
    try {
      await removeRecord('payments', pay.id);

      const linkedInv =
        patientInvoices.find((inv) => inv.id === pay.invoiceId) ||
        (pay.invoiceId?.startsWith('csv_inv_ref_')
          ? patientInvoices.find((inv) => inv.status !== 'Annulée')
          : undefined) ||
        null;

      if (linkedInv) {
        if (linkedInv.id.startsWith('csv_inv_') && !linkedInv.id.startsWith('csv_inv_auto_')) {
          await ensureCsvInvoiceSynced(linkedInv.id);
        }
        const amt = Number(pay.amount || 0);
        const nextPaid =
          pay.payerType === 'Mutuelle'
            ? Number(linkedInv.paidAmount || 0)
            : Math.max(0, Number(linkedInv.paidAmount || 0) - amt);
        const nextInsPaid =
          pay.payerType === 'Mutuelle'
            ? Math.max(0, Number(linkedInv.insurancePaidAmount || 0) - amt)
            : Number(linkedInv.insurancePaidAmount || 0);
        const totalPaidOverall = nextPaid + nextInsPaid;
        const invTotal = Math.max(0, Number(linkedInv.totalAmount || 0));
        const nextStatus: InvoiceStatus =
          linkedInv.status === 'Annulée'
            ? 'Annulée'
            : invTotal > 0 && totalPaidOverall >= invTotal - 0.01
            ? 'Payée'
            : totalPaidOverall > 0.01
            ? 'Partiellement payée'
            : 'Émise';
        await saveRecord(
          'invoices',
          linkedInv.id,
          {
            paidAmount: nextPaid,
            insurancePaidAmount: nextInsPaid,
            status: nextStatus,
          },
          false
        );
        if (linkedInv.planId && nextStatus !== 'Payée') {
          const linkedPlan = treatmentPlans.find((pl) => pl.id === linkedInv.planId);
          if (linkedPlan && linkedPlan.status === 'Terminé') {
            await saveRecord('treatmentPlans', linkedPlan.id, { status: 'En cours' }, false);
          }
        }
      }

      if (pay.actIdRef) {
        const linkedUnifiedAct = unifiedPatientActs.find((a) => a.id === pay.actIdRef) || null;
        const nextNotePaid = Math.max(
          0,
          (linkedUnifiedAct ? linkedUnifiedAct.receivedAmount : 0) - Number(pay.amount || 0)
        );
        const nextActStatus: 'En attente' | 'En cours' | 'Fini' =
          linkedUnifiedAct && linkedUnifiedAct.price > 0 && nextNotePaid >= linkedUnifiedAct.price - 0.01
            ? 'Fini'
            : nextNotePaid > 0.01
            ? 'En cours'
            : linkedUnifiedAct?.status === 'Fini'
            ? 'En cours'
            : (linkedUnifiedAct?.status as 'En attente' | 'En cours' | 'Fini') || 'En attente';

        try {
          const noteRef = doc(db, 'patients', selectedPatient.id, 'clinicalNotes', pay.actIdRef);
          const noteSnap = await getDoc(noteRef);
          if (noteSnap.exists()) {
            await updateDoc(noteRef, {
              paidAmount: nextNotePaid,
              status: nextActStatus,
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          // Ignore if actIdRef does not correspond to a clinicalNotes document
        }

        if (linkedUnifiedAct && linkedUnifiedAct.isCsvOrigin) {
          const patName = (
            selectedPatient.fullName ||
            `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()
          ).slice(0, 150);
          upsertCsvClinicalActOverride({
            id: linkedUnifiedAct.id,
            date: linkedUnifiedAct.date || todayISO(),
            realizationDate: linkedUnifiedAct.realizationDate || todayISO(),
            patientId: selectedPatient.id,
            patientFileNumber: selectedPatient.fileNumber,
            patientName: patName,
            actName: linkedUnifiedAct.actName,
            teeth: linkedUnifiedAct.tooth,
            price: linkedUnifiedAct.price,
            receivedAmount: nextNotePaid,
            remainingAmount: Math.max(0, linkedUnifiedAct.price - nextNotePaid),
            practitionerId: linkedUnifiedAct.practitionerId,
            practitionerName: linkedUnifiedAct.practitionerName,
            status: nextActStatus,
            isCsvArchive: true,
          });
        }
      }
      void touchPatientUpdatedAt(selectedPatient.id);

      setConfirmDeletePatientPayment(null);
      showToast(`Encaissement ${pay.receiptNumber} supprimé et soldes recalculés.`, 'info');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Erreur lors de la suppression du paiement.',
        'error'
      );
    } finally {
      setDeletingPatientPayment(false);
    }
  };

  const handlePrintMedicalDocument = (docItem: MedicalDocument) => {
    if (!selectedPatient) return;
    const kind =
      docItem.docType === 'Ordonnance'
        ? 'prescription'
        : docItem.docType === 'Feuille de soins'
        ? 'care-sheet'
        : docItem.docType === "Note d'honoraires"
        ? 'fee-note'
        : 'certificate';

    setPrintableDoc({
      kind,
      title: docItem.title || docItem.docType,
      subtitle: docItem.docType,
      date: docItem.date || todayISO(),
      patientName:
        docItem.patientName ||
        selectedPatient.fullName ||
        `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim(),
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName: docItem.practitionerName || staffProfile?.displayName || 'Praticien',
      prescriptions: docItem.prescriptions,
      bodyText: docItem.bodyText || docItem.medicationsText || docItem.actsText,
      totalAmount: docItem.amount,
      paymentMethod: docItem.paymentMethod,
    });
  };

  const handlePrintTreatmentPlan = (plan: TreatmentPlan) => {
    if (!selectedPatient) return;
    setPrintableDoc({
      kind: 'quote',
      title: `Devis & Plan de Traitement ${plan.isAlternative ? '(Option Alternative)' : ''}`,
      subtitle: plan.title,
      reference: plan.quoteNumber,
      date: plan.quoteDate || todayISO(),
      patientName: plan.patientName,
      patientCin: selectedPatient.cin,
      patientPhone: selectedPatient.phone,
      patientInsurance: `${selectedPatient.insuranceType} (${selectedPatient.coverageRate}%)`,
      patientInsuranceNumber: selectedPatient.insuranceNumber,
      practitionerName: plan.practitionerName,
      items: (plan.items || []).map((it) => ({
        label: `${it.phase} — ${it.actName}`,
        tooth: it.tooth,
        qty: it.quantity,
        unitPrice: it.unitPrice,
        total: Math.max(0, it.unitPrice * it.quantity - it.discount),
      })),
      totalAmount: plan.totalAmount,
      insuranceShare: plan.insuranceEstimated || 0,
      patientShare: Math.max(0, plan.totalAmount - (plan.insuranceEstimated || 0)),
      consentText:
        'Je déclare avoir été informé(e) des alternatives thérapeutiques, des délais et des honoraires prévisionnels exposés dans le présent devis. Validité du devis : 60 jours.',
    });
  };

  const handleExportPatientsCsv = (targetPatients: Patient[], singlePatient?: Patient) => {
    if (targetPatients.length === 0) {
      showToast('Aucun patient à exporter.', 'info');
      return;
    }

    const headers = [
      'Numéro de dossier',
      'Nom',
      'Prénom',
      'Téléphone',
      'CIN',
      'Date de dernière visite',
    ];

    const rows = targetPatients.map((p) => {
      const lastVisitIso = lastVisitDateByPatient.get(p.id);
      return [
        p.fileNumber,
        p.lastName,
        p.firstName,
        p.phone,
        p.cin || '',
        lastVisitIso ? formatDateFR(lastVisitIso) : 'Aucune',
      ];
    });

    const filename = singlePatient
      ? `patient-${singlePatient.fileNumber || singlePatient.id}-${todayISO()}.csv`
      : `patients-${todayISO()}.csv`;

    exportToCsv(filename, headers, rows);

    void logActivity({
      category: 'patient',
      title: singlePatient ? 'Export CSV fiche patient' : 'Export CSV des patients',
      detail: singlePatient
        ? `${singlePatient.firstName} ${singlePatient.lastName} (${singlePatient.fileNumber})`
        : `${targetPatients.length} dossier(s) patient exporté(s)`,
      section: 'patients',
      patientId: singlePatient?.id,
    });

    showToast(
      singlePatient
        ? `Fiche de ${singlePatient.firstName} ${singlePatient.lastName} exportée en CSV.`
        : `${targetPatients.length} dossier(s) patient exporté(s) en CSV.`,
      'success'
    );
  };

  if (!canAccessSection(activeRole, 'patients')) {
    return <AccessDeniedView sectionLabel="Patients" />;
  }

  const handleCallDirectoryPatient = async (
    e: React.MouseEvent,
    patient: Patient
  ) => {
    e.stopPropagation();
    const telUri = buildTelUri(patient.phone);
    if (!telUri) {
      showToast('Aucun numéro de téléphone valide enregistré pour ce patient.', 'error');
      return;
    }
    const patientLabel =
      patient.fullName || `${patient.firstName} ${patient.lastName}`.trim() || 'Patient';
    if (!permissions.canManageRecalls) {
      triggerExternalActionLink(telUri, false);
      showToast(`Appel initié vers ${patientLabel} (${patient.phone}).`, 'info');
      return;
    }
    if (callingPatientId) return;
    setCallingPatientId(patient.id);
    try {
      const ok = await contactPatientDirect(patient, 'Appel');
      if (ok) {
        showToast(`Appel initié vers ${patientLabel} (${patient.phone}) et journalisé.`, 'info');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Impossible de lancer l'appel vers ce patient.",
        'error'
      );
    } finally {
      setCallingPatientId(null);
    }
  };

  if (!selectedPatient) {
    if (isEmbedded) {
      return null;
    }
    return (
      <div className="space-y-5">
        {/* Directory Search & Filters */}
        <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 w-full sm:flex-1">
              <div className="relative w-full sm:flex-1 sm:min-w-[240px] sm:max-w-md">
                <Search className="h-4 w-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Recherche instantanée : Nom, N° Dossier, Téléphone, CIN..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-sky-500 focus:outline-none"
                />
              </div>

              <select
                aria-label="Filtrer par couverture médicale"
                value={insuranceFilter}
                onChange={(e) => setInsuranceFilter(e.target.value)}
                className="w-full sm:w-auto min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-700 dark:text-slate-200"
              >
                <option value="all">Toutes couvertures (AMO / CNSS / CNOPS)</option>
                <option value="AMO">AMO</option>
                <option value="CNSS">CNSS</option>
                <option value="CNOPS">CNOPS</option>
                <option value="Mutuelle Privée">Mutuelle Privée</option>
                <option value="Aucune">Sans mutuelle</option>
              </select>

              <select
                aria-label="Filtrer par tranche d'âge"
                value={ageGroupFilter}
                onChange={(e) =>
                  setAgeGroupFilter(e.target.value as PatientAgeGroupFilter)
                }
                className="w-full sm:w-auto min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-700 dark:text-slate-200"
              >
                <option value="all">Toutes tranches d&apos;âge</option>
                <option value="under18">&lt; 18 ans (Enfants / Ados)</option>
                <option value="18to60">18 – 60 ans (Adultes)</option>
                <option value="over60">&gt; 60 ans (Seniors)</option>
                <option value="unknown">Âge non renseigné</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => handleExportPatientsCsv(patients)}
                disabled={patients.length === 0}
                title="Exporter la liste complète des patients au format CSV"
                className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Exporter CSV</span>
              </button>
              {permissions.canEditPatientsIdentity && (
                <button
                  type="button"
                  onClick={openNewPatientModal}
                  className="flex-1 sm:flex-initial min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-700 transition-colors whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Nouveau Patient</span>
                </button>
              )}
            </div>
          </div>

          {permissions.canViewFinancialTotals && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div
                role="group"
                aria-label="Filtrer par statut de paiement"
                className="flex flex-wrap items-center gap-1.5"
              >
                <button
                  type="button"
                  onClick={() => setPaymentStatusFilter('all')}
                  aria-pressed={paymentStatusFilter === 'all'}
                  className={`min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    paymentStatusFilter === 'all'
                      ? 'border-sky-600 bg-sky-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  <span>Tous les patients</span>
                  <span className="font-mono text-[11px] opacity-85">({directoryPaymentStats.totalCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentStatusFilter('unpaid')}
                  aria-pressed={paymentStatusFilter === 'unpaid'}
                  className={`min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    paymentStatusFilter === 'unpaid'
                      ? 'border-rose-600 bg-rose-600 text-white'
                      : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span>Paiement non terminé</span>
                  <span className="font-mono text-[11px] opacity-90">({directoryPaymentStats.unpaidCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentStatusFilter('paid')}
                  aria-pressed={paymentStatusFilter === 'paid'}
                  className={`min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    paymentStatusFilter === 'paid'
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Paiement terminé</span>
                  <span className="font-mono text-[11px] opacity-90">({directoryPaymentStats.paidCount})</span>
                </button>
              </div>

              {paymentStatusFilter === 'unpaid' && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-2.5 py-1 font-medium text-rose-700 dark:text-rose-300">
                    <span>Relance paiements :</span>
                    <strong className="font-mono tabular-nums">{formatMAD(filteredUnpaidBalanceTotal)}</strong>
                    <span>restants</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Patients Table (all 14 CSV columns) */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 px-4 py-2.5 text-xs">
            <span className="font-medium text-slate-600 dark:text-slate-300">
              {filteredPatients.length} patient{filteredPatients.length > 1 ? 's' : ''} affiché{filteredPatients.length > 1 ? 's' : ''} (sur {patients.length})
            </span>
            {totalPages > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  Précédent
                </button>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  Page {Math.min(page, totalPages)} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  Suivant
                </button>
              </div>
            )}
          </div>
          {/* Mobile Patient Cards (< md) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {paginatedPatients.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                Aucun patient ne correspond à votre recherche.
              </div>
            ) : (
              paginatedPatients.map((p) => {
                const lastRdv = p.lastAppointmentDate || lastVisitDateByPatient.get(p.id) || '';
                const age = p.birthDate ? getPatientAge(p.birthDate) : null;
                const telUri = buildTelUri(p.phone);
                const rowStatus = permissions.canViewFinancialTotals
                  ? resolvePatientPaymentStatus(p, patientFinancialsByPatient)
                  : null;
                const patientDisplayName =
                  p.fullName || `${p.lastName} ${p.firstName}`.trim();
                return (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedPatientId(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedPatientId(p.id);
                      }
                    }}
                    className="w-full text-left px-4 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 active:bg-slate-100 dark:active:bg-slate-800 transition-colors space-y-2 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                            {p.fileNumber}
                          </span>
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                            {patientDisplayName}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate mt-0.5">
                          {p.phone || 'Sans tél'}
                          {age !== null ? ` · ${age} ans` : ''}
                          {p.insuranceType && p.insuranceType !== 'Aucune' ? ` · ${p.insuranceType}` : ''}
                        </p>
                      </div>

                      <div className="text-right shrink-0 space-y-0.5">
                        {rowStatus && (
                          <p
                            className={`font-mono text-xs font-bold tabular-nums ${
                              rowStatus.isUnpaid
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {rowStatus.isUnpaid ? `${formatMAD(rowStatus.patientBalanceDue)} dû` : 'Soldé'}
                          </p>
                        )}
                        <p className="font-mono text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                          {lastRdv ? `RDV ${formatDateFR(lastRdv)}` : 'Dossier 360° →'}
                        </p>
                      </div>
                    </div>

                    {p.hasCriticalAlert && (
                      <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 dark:text-red-400">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span className="truncate">{p.alertSummary || 'Alerte médicale critique'}</span>
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        disabled={!telUri || callingPatientId === p.id}
                        onClick={(e) => void handleCallDirectoryPatient(e, p)}
                        title={telUri ? `Appeler ${patientDisplayName} (${p.phone})` : 'Numéro de téléphone manquant'}
                        aria-label={telUri ? `Appeler ${patientDisplayName}` : `Numéro de téléphone manquant pour ${patientDisplayName}`}
                        className={`min-h-[38px] inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                          rowStatus?.isUnpaid && telUri
                            ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                        }`}
                      >
                        <Phone className="h-3.5 w-3.5 shrink-0" />
                        <span>{callingPatientId === p.id ? 'Appel...' : 'Appeler'}</span>
                      </button>

                      <span className="text-[11px] font-medium text-sky-700 dark:text-sky-400">
                        Ouvrir dossier →
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  <th className="px-3 py-3 font-medium">Num</th>
                  <th className="px-3 py-3 font-medium">Patient</th>
                  <th className="px-3 py-3 font-medium">Sexe</th>
                  <th className="px-3 py-3 font-medium">Né le</th>
                  <th className="px-3 py-3 font-medium">Téléphone</th>
                  {permissions.canViewFinancialTotals && (
                    <>
                      <th className="px-3 py-3 font-medium text-right">Total</th>
                      <th className="px-3 py-3 font-medium text-right">Reste à payer</th>
                      <th className="px-3 py-3 font-medium text-right">Solde</th>
                    </>
                  )}
                  <th className="px-3 py-3 font-medium">Dernier RDV</th>
                  <th className="px-3 py-3 font-medium">Source de référence</th>
                  <th className="px-3 py-3 font-medium">Créé le / Par</th>
                  <th className="px-3 py-3 font-medium">Mis à jour à / par</th>
                  <th className="px-3 py-3 font-medium text-right">Actions &amp; Dossier</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {paginatedPatients.length === 0 ? (
                  <tr>
                    <td colSpan={permissions.canViewFinancialTotals ? 13 : 10} className="px-4 py-10 text-center text-slate-500 dark:text-slate-400">
                      Aucun patient ne correspond à votre recherche.
                    </td>
                  </tr>
                ) : (
                  paginatedPatients.map((p) => {
                    const lastRdv = p.lastAppointmentDate || lastVisitDateByPatient.get(p.id) || '';
                    const telUri = buildTelUri(p.phone);
                    const rowStatus = permissions.canViewFinancialTotals
                      ? resolvePatientPaymentStatus(p, patientFinancialsByPatient)
                      : null;
                    const patientDisplayName =
                      p.fullName || `${p.lastName} ${p.firstName}`.trim();
                    return (
                      <tr
                        key={p.id}
                        onClick={() => setSelectedPatientId(p.id)}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                      >
                        <td className="px-3 py-2.5 font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {p.fileNumber}
                        </td>
                        <td className="px-3 py-2.5 min-w-[160px]">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {patientDisplayName}
                          </p>
                          {(p.cin || p.hasCriticalAlert) && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {p.cin ? `CIN ${p.cin}` : ''}
                              {p.hasCriticalAlert ? (
                                <span className="ml-1 inline-flex items-center gap-0.5 text-red-600 dark:text-red-400 font-semibold">
                                  <AlertTriangle className="h-3 w-3" />
                                  {p.alertSummary || 'Alerte'}
                                </span>
                              ) : null}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {p.gender || '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {p.birthDate ? (
                            <>
                              {formatDateFR(p.birthDate)}
                              {(() => {
                                const age = getPatientAge(p.birthDate);
                                return age !== null ? (
                                  <span className="ml-1 text-[10px] text-slate-400 dark:text-slate-500">
                                    ({age} ans)
                                  </span>
                                ) : null;
                              })()}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {p.phone || '—'}
                        </td>
                        {rowStatus && (
                          <>
                            <td className="px-3 py-2.5 text-right font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                              {formatMAD(rowStatus.totalBilled)}
                            </td>
                            <td
                              className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                rowStatus.isUnpaid
                                  ? 'text-red-700 dark:text-red-400'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {formatMAD(rowStatus.patientBalanceDue)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                              {formatMAD(Number(p.walletBalance || 0))}
                            </td>
                          </>
                        )}
                        <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          {lastRdv ? formatDateFR(lastRdv) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {p.referralSource || '—'}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          <div>{p.csvCreatedAt || '—'}</div>
                          {p.csvCreatedBy && <div className="text-slate-700 dark:text-slate-300">{p.csvCreatedBy}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          <div>{p.csvUpdatedAt || '—'}</div>
                          {p.csvUpdatedBy && <div className="text-slate-700 dark:text-slate-300">{p.csvUpdatedBy}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={!telUri || callingPatientId === p.id}
                              onClick={(e) => void handleCallDirectoryPatient(e, p)}
                              title={telUri ? `Appeler ${patientDisplayName} (${p.phone})` : 'Numéro de téléphone manquant'}
                              aria-label={telUri ? `Appeler ${patientDisplayName}` : `Numéro de téléphone manquant pour ${patientDisplayName}`}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                rowStatus?.isUnpaid && telUri
                                  ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:border-emerald-300 dark:hover:border-emerald-800'
                              }`}
                            >
                              <Phone className="h-3.5 w-3.5 shrink-0" />
                              <span>{callingPatientId === p.id ? 'Appel...' : 'Appeler'}</span>
                            </button>
                            {permissions.canEditPatientsIdentity && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditPatientModal(p);
                                }}
                                title="Modifier la fiche patient"
                                aria-label={`Modifier ${p.firstName} ${p.lastName}`}
                                className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {actualRole === 'titulaire' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeletePatientTarget(p);
                                }}
                                title="Supprimer le dossier patient"
                                aria-label={`Supprimer ${p.firstName} ${p.lastName}`}
                                className="inline-flex items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-1.5 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedPatientId(p.id);
                              }}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/60"
                            >
                              Ouvrir
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Patient Modal */}
        {showPatientModal && (
          <PatientModal
            editing={!!editingPatient}
            saving={savingPatient}
            form={patientForm}
            setForm={setPatientForm}
            practitioners={practitioners}
            disablePractitionerSelect={actualRole === 'collaborateur'}
            canEditMedical={permissions.canEditOdontogramAndNotes || !editingPatient}
            onClose={() => setShowPatientModal(false)}
            onSubmit={handleSavePatient}
          />
        )}

        <ConfirmActionModal
          open={Boolean(deletePatientTarget)}
          title="Supprimer ce dossier patient ?"
          subtitle={
            deletePatientTarget
              ? `${deletePatientTarget.firstName} ${deletePatientTarget.lastName} · ${deletePatientTarget.fileNumber}`
              : undefined
          }
          description="Cette action supprime le dossier patient de l'annuaire actif. Vérifiez qu'aucune facture ou prise en charge en cours n'y est rattachée."
          tone="danger"
          confirmLabel="Confirmer la suppression"
          busy={deletingPatient}
          onConfirm={handleConfirmDeletePatient}
          onCancel={() => setDeletePatientTarget(null)}
        />
      </div>
    );
  }

  // Patient 360° Workspace
  return (
    <div className="space-y-5">
      {/* Persistent Critical Medical Alert Banner */}
      {selectedPatient.hasCriticalAlert && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-300 dark:border-red-700 bg-red-600 dark:bg-red-700 px-4 sm:px-5 py-3 text-white">
          <div className="flex items-center gap-3 min-w-0">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wider">Alerte Médicale Critique</p>
              <p className="text-sm font-medium break-words">
                {selectedPatient.alertSummary || 'Antécédents médicaux critiques signalés dans l\'anamnèse.'}
              </p>
            </div>
          </div>
          {selectedPatient.anamnesis?.notes && (
            <span className="hidden md:block text-xs bg-red-700/80 dark:bg-red-900/60 rounded-lg px-3 py-1.5">
              {selectedPatient.anamnesis.notes}
            </span>
          )}
        </div>
      )}

      {/* Patient Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0 flex-1">
            <button
              type="button"
              onClick={closeSelectedPatient}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline mb-1"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{isEmbedded ? 'Retour aux rendez-vous' : 'Retour au répertoire patients'}</span>
            </button>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                {selectedPatient.fullName || `${selectedPatient.firstName} ${selectedPatient.lastName}`.trim()}
              </h2>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                N° {selectedPatient.fileNumber}
              </span>
              {selectedPatient.gender && (
                <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
                  {selectedPatient.gender}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Né(e) le :{' '}
              {selectedPatient.birthDate ? (
                <>
                  {formatDateFR(selectedPatient.birthDate)}
                  {(() => {
                    const age = getPatientAge(selectedPatient.birthDate);
                    return age !== null ? ` (${age} ans)` : '';
                  })()}
                </>
              ) : (
                '—'
              )}{' '}
              · CIN : {selectedPatient.cin || '—'} · Tél :{' '}
              <span className="font-mono tabular-nums">{selectedPatient.phone || '—'}</span> · Couverture :{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {selectedPatient.insuranceType} ({selectedPatient.coverageRate}%)
              </strong>{' '}
              {selectedPatient.insuranceNumber ? `· N° ${selectedPatient.insuranceNumber}` : ''}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Dernier RDV : {selectedPatient.lastAppointmentDate ? formatDateFR(selectedPatient.lastAppointmentDate) : '—'} · Source :{' '}
              {selectedPatient.referralSource || '—'} · Créé : {selectedPatient.csvCreatedAt || '—'}
              {selectedPatient.csvCreatedBy ? ` (${selectedPatient.csvCreatedBy})` : ''} · Màj : {selectedPatient.csvUpdatedAt || '—'}
              {selectedPatient.csvUpdatedBy ? ` (${selectedPatient.csvUpdatedBy})` : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {permissions.canViewFinancialTotals && (
              <div className="flex flex-wrap items-center justify-between sm:justify-start gap-3 w-full sm:w-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2 text-left sm:text-right">
                <div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">Total soins</p>
                  <p className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatMAD(patientTotalBilled)}
                  </p>
                </div>
                {Number(selectedPatient.walletBalance || 0) > 0 && (
                  <div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">Solde portefeuille</p>
                    <p className="font-mono text-xs font-semibold text-sky-700 dark:text-sky-400 tabular-nums">
                      {formatMAD(Number(selectedPatient.walletBalance || 0))}
                    </p>
                  </div>
                )}
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Reste à payer</p>
                  <p
                    className={`font-mono text-sm font-bold tabular-nums ${
                      patientBalanceDue > 0.01
                        ? 'text-red-700 dark:text-red-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {formatMAD(patientBalanceDue)}
                  </p>
                  {patientInsuranceDue > 0.01 && (
                    <p className="font-mono text-[10px] text-sky-700 dark:text-sky-400 tabular-nums">
                      + {formatMAD(patientInsuranceDue)} mutuelle
                    </p>
                  )}
                </div>
              </div>
            )}
            {permissions.canManageRecalls && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!selectedPatient.phone?.trim() || Boolean(sendingDirectChannel)}
                  onClick={() => void handleDirectPatientContact('WhatsApp')}
                  title={
                    selectedPatient.phone?.trim()
                      ? `Contacter ${selectedPatient.firstName} par WhatsApp`
                      : 'Ajoutez un numéro de téléphone dans la fiche patient'
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-45 whitespace-nowrap min-h-[40px]"
                >
                  <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{sendingDirectChannel === 'WhatsApp' ? 'WA...' : 'WhatsApp'}</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedPatient.phone?.trim() || Boolean(sendingDirectChannel)}
                  onClick={() => void handleDirectPatientContact('SMS')}
                  title={
                    selectedPatient.phone?.trim()
                      ? `Envoyer un SMS à ${selectedPatient.firstName}`
                      : 'Ajoutez un numéro de téléphone dans la fiche patient'
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-3 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-45 whitespace-nowrap min-h-[40px]"
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                  <span>{sendingDirectChannel === 'SMS' ? 'SMS...' : 'Messages'}</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedPatient.phone?.trim() || Boolean(sendingDirectChannel)}
                  onClick={() => void handleDirectPatientContact('Appel')}
                  title={
                    selectedPatient.phone?.trim()
                      ? `Appeler ${selectedPatient.phone}`
                      : 'Ajoutez un numéro de téléphone dans la fiche patient'
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors disabled:opacity-45 whitespace-nowrap min-h-[40px]"
                >
                  <Phone className="h-3.5 w-3.5 shrink-0" />
                  <span>Appeler</span>
                </button>
              </div>
            )}
            {permissions.canUploadImaging && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAnnotateTargetImage(null);
                    setCaptureInitialMode('document');
                    setCaptureInitialCategory('Ordonnance');
                    setShowQuickCaptureModal(true);
                  }}
                  title="Utiliser la caméra de l'appareil pour scanner et intégrer une ordonnance ou un rapport au dossier"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors shadow-xs whitespace-nowrap min-h-[40px]"
                >
                  <ScanLine className="h-3.5 w-3.5 shrink-0" />
                  <span>Scanner document (Caméra)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAnnotateTargetImage(null);
                    setCaptureInitialMode('imaging');
                    setCaptureInitialCategory('Photo Clinique');
                    setShowQuickCaptureModal(true);
                  }}
                  title="Prendre une photo clinique ou un cliché intra-oral avec la caméra et l'annoter"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#163B63] dark:bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500 transition-colors shadow-xs whitespace-nowrap min-h-[40px]"
                >
                  <Camera className="h-3.5 w-3.5 shrink-0" />
                  <span>Caméra &amp; Imagerie</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => handleExportPatientsCsv([selectedPatient], selectedPatient)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors whitespace-nowrap min-h-[40px]"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>Exporter CSV</span>
            </button>
            {permissions.canEditPatientsIdentity && (
              <button
                type="button"
                onClick={() => openEditPatientModal(selectedPatient)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap min-h-[40px]"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>Modifier Fiche &amp; Anamnèse</span>
              </button>
            )}
            {actualRole === 'titulaire' && (
              <button
                type="button"
                onClick={() => setDeletePatientTarget(selectedPatient)}
                title="Supprimer ce dossier patient"
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/80 dark:bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50 whitespace-nowrap min-h-[40px]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Supprimer</span>
              </button>
            )}
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mt-5 flex flex-nowrap sm:flex-wrap gap-1.5 overflow-x-auto scrollbar-none border-t border-slate-100 dark:border-slate-800 pt-4 pb-0.5">
          {(
            [
              ['odontogram', 'Odontogramme FDI'],
              ['timeline', 'Ligne de temps 360°'],
              ['notes', `Fil d'Actes (${unifiedPatientActs.length})`],
              ['history', 'Historique'],
              ...(permissions.canAccessImaging
                ? ([['imaging', `Documents & Imagerie (${imagingList.length})`]] as const)
                : []),
              ...(permissions.canViewFinancialTotals
                ? ([['finance', `Plans, Factures & Docs (${patientPlans.length} / ${patientInvoices.length})`]] as const)
                : []),
              ...(permissions.canManageRecalls
                ? ([
                    ['sms', `Rappels (${patientReminderHistory.length})`],
                    ['messages', `Historique des messages (${patientWhatsAppApiMessages.length})`],
                  ] as const)
                : []),
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === id
                  ? 'bg-sky-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'odontogram' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <OdontogramFDI
            key={selectedPatient.id}
            dentitionMode={selectedPatient.dentitionMode || 'adulte'}
            odontogram={selectedPatient.odontogram || {}}
            canEdit={permissions.canEditOdontogramAndNotes}
            onChangeDentitionMode={handleChangeDentitionMode}
            onUpdateTooth={handleUpdateOdontogramTooth}
            onUpdateTeethBatch={handleUpdateOdontogramTeethBatch}
            onQuickAddAct={(toothId, faces) => {
              const defaultAct = actsCatalog[0];
              setEditingActId(null);
              setEditingActSource(null);
              setEditingActCreatedBy('');
              setSplitActPerTooth(false);
              setNoteForm({
                parentActId: '',
                date: todayISO(),
                realizationDate: todayISO(),
                tooth: toothId,
                faces,
                actName: defaultAct?.name || 'Consultation & Bilan complet',
                actCode: defaultAct?.code || 'C01',
                materials: '',
                report: '',
                amount: defaultAct?.defaultPrice || 300,
                status: 'En attente',
                practitionerId: user?.uid || selectedPatient.assignedPractitionerId || '',
              });
              setShowNoteModal(true);
            }}
            onGenerateQuote={
              permissions.canCreatePlansAndQuotes ? (teeth) => setQuoteTeeth(teeth) : undefined
            }
          />
        </div>
      )}

      {activeTab === 'timeline' && (
        <PatientTimeline
          clinicalNotes={clinicalNotes}
          clinicalActs={visiblePatientCsvActs}
          medicalDocuments={patientMedicalDocs}
          imagingList={imagingList}
          treatmentPlans={patientPlans}
          invoices={patientInvoices}
          payments={patientPayments}
          labOrders={patientLabOrders}
          appointments={patientAppointmentHistory}
          recalls={patientRecalls}
          canViewFinancialTotals={permissions.canViewFinancialTotals}
          onOpenTab={setActiveTab}
          onPrintMedicalDocument={handlePrintMedicalDocument}
          onPrintTreatmentPlan={handlePrintTreatmentPlan}
          onSelectImaging={(img) => setSelectedImage(img)}
        />
      )}

      {activeTab === 'notes' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Actes Cliniques &amp; Historique des Soins ({unifiedPatientActs.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Ajoutez un paiement par acte, modifiez/supprimez un acte, ou générez et imprimez sa facture A4.
                </p>
              </div>
              {permissions.canEditOdontogramAndNotes && (
                <button
                  type="button"
                  onClick={() => {
                    const defaultAct = actsCatalog[0];
                    setEditingActId(null);
                    setEditingActSource(null);
                    setEditingActCreatedBy('');
                    setSplitActPerTooth(false);
                    setNoteForm({
                      parentActId: '',
                      date: todayISO(),
                      realizationDate: todayISO(),
                      tooth: '',
                      faces: '',
                      actName: defaultAct?.name || 'Consultation & Bilan complet',
                      actCode: defaultAct?.code || 'C01',
                      materials: '',
                      report: '',
                      amount: defaultAct?.defaultPrice || 300,
                      status: 'En attente',
                      practitionerId: user?.uid || selectedPatient.assignedPractitionerId || '',
                    });
                    setShowNoteModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Ajouter un acte</span>
                </button>
              )}
            </div>

            {unifiedPatientActs.length > 0 && permissions.canViewFinancialTotals && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Honoraires cumulés</p>
                  <p className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                    {formatMAD(patientActsTotals.price)}
                  </p>
                </div>
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5">
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300">Total encaissé sur actes</p>
                  <p className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                    {formatMAD(patientActsTotals.received)}
                  </p>
                </div>
                <div className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 px-3.5 py-2.5">
                  <p className="text-[11px] text-rose-700 dark:text-rose-300">Reste à régler</p>
                  <p className="font-mono text-sm font-bold text-rose-700 dark:text-rose-300 tabular-nums">
                    {formatMAD(patientActsTotals.remaining)}
                  </p>
                </div>
              </div>
            )}

            {unifiedPatientActs.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={actsSearch}
                    onChange={(e) => setActsSearch(e.target.value)}
                    placeholder="Rechercher acte, dent, praticien, N° facture..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
                {permissions.canViewFinancialTotals && (
                  <select
                    value={actsFilter}
                    onChange={(e) => setActsFilter(e.target.value as 'all' | 'unpaid' | 'unbilled')}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5 text-xs"
                  >
                    <option value="all">Tous les actes ({unifiedPatientActs.length})</option>
                    <option value="unpaid">Avec reste à payer</option>
                    <option value="unbilled">Non encore facturés</option>
                  </select>
                )}
              </div>
            )}

            {filteredPatientActs.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                {unifiedPatientActs.length === 0
                  ? 'Aucun acte clinique enregistré pour ce patient.'
                  : 'Aucun acte correspondant aux filtres sélectionnés.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      <th className="px-3 py-2.5 font-medium">Date / Réalisation</th>
                      <th className="px-3 py-2.5 font-medium">Acte &amp; Observations</th>
                      <th className="px-3 py-2.5 font-medium">Dents</th>
                      {permissions.canViewFinancialTotals && (
                        <>
                          <th className="px-3 py-2.5 font-medium text-right">Prix</th>
                          <th className="px-3 py-2.5 font-medium text-right">Reçu</th>
                          <th className="px-3 py-2.5 font-medium text-right">Reste</th>
                        </>
                      )}
                      <th className="px-3 py-2.5 font-medium">Praticien</th>
                      <th className="px-3 py-2.5 font-medium">Statut &amp; Facture</th>
                      <th className="px-3 py-2.5 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {hierarchicalPatientActs.map((row) => {
                      const act = row.act;
                      const canEditAct =
                        permissions.canEditOdontogramAndNotes &&
                        (actualRole === 'titulaire' || actualRole === 'collaborateur');
                      const canDeleteAct =
                        actualRole === 'titulaire' ||
                        (actualRole === 'collaborateur' &&
                          act.source === 'note' &&
                          act.createdBy === user?.uid);
                      const canPayAct = permissions.canCreateInvoicesAndPayments;
                      const canCreateInv = permissions.canCreateInvoicesAndPayments;
                      const canPrintExistingInv =
                        Boolean(act.linkedInvoice) && permissions.canViewFinancialTotals;
                      const actPays = patientPayments.filter(
                        (p) =>
                          p.actIdRef === act.id ||
                          (act.linkedInvoice ? p.invoiceId === act.linkedInvoice.id : false)
                      );

                      return (
                        <tr
                          key={act.id}
                          className={`align-top ${
                            row.isSubAct
                              ? 'bg-indigo-50/35 dark:bg-indigo-950/20 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/35'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            <div className={row.isSubAct ? 'pl-3 border-l-2 border-indigo-400 dark:border-indigo-500' : ''}>
                              <div>{act.date ? formatDateFR(act.date) : '—'}</div>
                              {act.realizationDate && act.realizationDate !== act.date && (
                                <div className="text-[10px] text-slate-400">
                                  Réal. {formatDateFR(act.realizationDate)}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-slate-800 dark:text-slate-200 min-w-[220px] max-w-xs">
                            <div className={`flex items-start gap-1.5 ${row.isSubAct ? 'pl-3' : ''}`}>
                              {row.isSubAct && (
                                <CornerDownRight className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400 shrink-0 mt-0.5" />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {row.isSubAct && (
                                    <span className="rounded bg-indigo-100 dark:bg-indigo-950/80 border border-indigo-200 dark:border-indigo-800 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                                      {row.isOrphanSubAct && row.parentAct
                                        ? `Sous-acte de : ${row.parentAct.actName}`
                                        : 'Sous-acte'}
                                    </span>
                                  )}
                                  {act.actCode && (
                                    <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                                      {act.actCode}
                                    </span>
                                  )}
                                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                                    {act.actName}
                                  </span>
                                </div>
                                {!row.isSubAct && row.subActsCount > 0 && (
                                  <div className="mt-1 inline-flex flex-wrap items-center gap-1.5 rounded-md border border-indigo-200/80 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/40 px-2 py-0.5 text-[10px] text-indigo-700 dark:text-indigo-300">
                                    <span className="font-semibold">
                                      {row.subActsCount} sous-acte{row.subActsCount > 1 ? 's' : ''}
                                    </span>
                                    {permissions.canViewFinancialTotals && (
                                      <span className="font-mono">
                                        · Cumul {formatMAD(row.groupTotals.totalPrice)} (Reste{' '}
                                        {formatMAD(row.groupTotals.totalRemaining)})
                                      </span>
                                    )}
                                  </div>
                                )}
                                {act.materials && (
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Matériaux : {act.materials}
                                  </p>
                                )}
                                {act.report && (
                                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 line-clamp-2">
                                    {act.report}
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 font-mono text-sky-700 dark:text-sky-400 whitespace-nowrap">
                            {act.tooth || '—'}
                            {act.faces ? ` (${act.faces})` : ''}
                          </td>
                          {permissions.canViewFinancialTotals && (
                            <>
                              <td className="px-3 py-2.5 text-right font-mono font-medium text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                                {formatMAD(act.price)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                                {formatMAD(act.receivedAmount)}
                              </td>
                              <td
                                className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                  act.remainingAmount > 0
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {formatMAD(act.remainingAmount)}
                              </td>
                            </>
                          )}
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {act.practitionerName}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                                  act.status === 'Fini'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                    : act.status === 'En cours'
                                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                                    : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                {act.status}
                              </span>
                              {permissions.canViewFinancialTotals && (
                                <span
                                  className={`font-mono text-[10px] ${
                                    act.linkedInvoice || act.billed
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-slate-400 dark:text-slate-500'
                                  }`}
                                >
                                  {act.linkedInvoice
                                    ? act.linkedInvoice.invoiceNumber
                                    : act.billed
                                    ? 'Facturé'
                                    : 'Non facturé'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right min-w-[230px]">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {canEditAct && !row.isSubAct && (
                                <button
                                  type="button"
                                  onClick={() => openAddSubActModal(act)}
                                  title="Ajouter un sous-acte rattaché à cet acte"
                                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 px-2 py-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 whitespace-nowrap shrink-0"
                                >
                                  <Plus className="h-3 w-3 shrink-0" />
                                  <span>Sous-acte</span>
                                </button>
                              )}
                              {canPayAct && (act.remainingAmount > 0 || act.price === 0) && (
                                <button
                                  type="button"
                                  onClick={() => openPayActModal(act)}
                                  title="Enregistrer un paiement pour cet acte"
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
                                >
                                  <CreditCard className="h-3 w-3 shrink-0" />
                                  <span>Paiement</span>
                                </button>
                              )}
                              {canPayAct && act.remainingAmount <= 0 && act.price > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  <span>Soldé</span>
                                </span>
                              )}
                              {canPayAct && actPays.length === 1 && (
                                <button
                                  type="button"
                                  onClick={() => openEditPatientPaymentModal(actPays[0])}
                                  title={`Modifier le paiement (${formatMAD(actPays[0].amount)})`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 whitespace-nowrap shrink-0"
                                >
                                  <Pencil className="h-3 w-3 shrink-0" />
                                  <span>Modifier paiement</span>
                                </button>
                              )}
                              {canPayAct && actPays.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => openPayActModal(act)}
                                  title={`Voir et modifier les ${actPays.length} paiements de cet acte`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 whitespace-nowrap shrink-0"
                                >
                                  <Pencil className="h-3 w-3 shrink-0" />
                                  <span>Paiements ({actPays.length})</span>
                                </button>
                              )}
                              {(canCreateInv || canPrintExistingInv) && (
                                <button
                                  type="button"
                                  disabled={busyActId === act.id}
                                  onClick={() => void handleCreateAndPrintInvoiceForAct(act)}
                                  title={
                                    act.linkedInvoice
                                      ? `Imprimer la facture ${act.linkedInvoice.invoiceNumber}`
                                      : 'Créer une facture pour cet acte et l’imprimer'
                                  }
                                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium border disabled:opacity-50 whitespace-nowrap shrink-0 ${
                                    act.linkedInvoice
                                      ? 'border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50'
                                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                                  }`}
                                >
                                  <Printer className="h-3 w-3 shrink-0" />
                                  <span>
                                    {busyActId === act.id
                                      ? 'Facturation...'
                                      : act.linkedInvoice
                                      ? 'Imprimer facture'
                                      : 'Facturer & Imprimer'}
                                  </span>
                                </button>
                              )}
                              {canEditAct && act.status !== 'Fini' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmFinishActTarget({
                                      id: act.id,
                                      source: act.source,
                                      actCode: act.actCode,
                                      actName: act.actName,
                                      tooth: act.tooth,
                                      faces: act.faces,
                                      date: act.date,
                                      realizationDate: act.realizationDate,
                                      practitionerId: act.practitionerId,
                                      practitionerName: act.practitionerName,
                                      materials: act.materials,
                                      report: act.report,
                                      price: act.price,
                                      receivedAmount: act.receivedAmount,
                                      remainingAmount: act.remainingAmount,
                                      linkedInvoice: act.linkedInvoice,
                                    })
                                  }
                                  title="Confirmer cet acte comme réalisé (Fini)"
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 whitespace-nowrap shrink-0"
                                >
                                  <Check className="h-3 w-3 shrink-0" />
                                  <span>Confirmer</span>
                                </button>
                              )}
                              {canEditAct && (
                                <button
                                  type="button"
                                  onClick={() => openEditActModal(act)}
                                  title="Modifier cet acte"
                                  aria-label={`Modifier ${act.actName}`}
                                  className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {canDeleteAct && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteActTarget({
                                      id: act.id,
                                      source: act.source,
                                      isCsvOrigin: act.isCsvOrigin,
                                      actName: act.actName,
                                      date: act.date,
                                      tooth: act.tooth,
                                      price: act.price,
                                      linkedInvoiceNumber: act.linkedInvoice?.invoiceNumber,
                                      subActsCount: row.subActsCount,
                                    })
                                  }
                                  title="Supprimer cet acte"
                                  aria-label={`Supprimer ${act.actName}`}
                                  className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-1.5 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50 shrink-0"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-5">
          {/* Section financière demandée : Résumé des paiements et restes à payer */}
          {permissions.canViewFinancialTotals ? (
            <PatientDebtWaterfall
              patient={selectedPatient}
              invoices={invoices}
              payments={payments}
              clinicalActs={clinicalActs}
              unifiedActs={unifiedPatientActs}
              canNavigateFinance={permissions.canViewFinancialTotals}
              onNavigateInvoices={() => setActiveSection('invoices')}
              onNavigatePayments={() => setActiveSection('payments')}
            />
          ) : (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2">
              <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
                <Lock className="h-4 w-4 text-slate-400" />
                <h3 className="text-sm font-semibold">Résumé des paiements et restes à payer</h3>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                L'accès aux données financières et à l'évolution de la dette patient est réservé aux praticiens et au secrétariat.
              </p>
            </div>
          )}

          {/* Historique des rendez-vous et passages */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-[#1598C7] dark:text-sky-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Historique des visites &amp; rendez-vous ({patientAppointmentHistory.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isEmbedded) {
                    closeSelectedPatient();
                  } else {
                    setActiveSection('appointments');
                  }
                }}
                className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
              >
                {isEmbedded ? 'Fermer le dossier' : "Ouvrir l'agenda"}
              </button>
            </div>

            {patientAppointmentHistory.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Aucun rendez-vous enregistré pour ce patient.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {patientAppointmentHistory.map((apt) => (
                  <div
                    key={apt.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                          {formatDateFR(apt.date)} · {apt.startTime}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600">·</span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {apt.actType}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {apt.practitionerName} · {apt.chair} ({apt.durationMinutes} min)
                        {apt.notes ? ` · ${apt.notes}` : ''}
                      </p>
                    </div>
                    <span
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                        apt.status === 'Terminé'
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : apt.status === 'Annulé' || apt.status === 'Absent'
                          ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                          : 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                      }`}
                    >
                      {apt.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'imaging' && (() => {
        const DOC_CATS: ImagingCategory[] = [
          'Ordonnance',
          'Rapport médical',
          'Compte-rendu',
          'Feuille de soins',
          'Document',
        ];
        const filteredImaging = imagingList.filter((img) => {
          if (imagingFilter === 'documents') return DOC_CATS.includes(img.category);
          if (imagingFilter === 'radios') return !DOC_CATS.includes(img.category);
          return true;
        });
        const canEditSelectedImage = Boolean(
          selectedImage && (permissions.canUploadImaging || actualRole === 'titulaire')
        );
        const canDeleteSelectedImage = Boolean(
          selectedImage &&
            (actualRole === 'titulaire' ||
              (permissions.canUploadImaging && selectedImage.uploadedBy === user?.uid))
        );
        return (
        <div className="space-y-5">
          {/* Upload & Camera Document Scanner Bar */}
          {permissions.canUploadImaging && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value as ImagingCategory)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 min-h-[40px]"
                >
                  <option value="Photo Clinique">Photo Clinique</option>
                  <option value="Cliché Intra-oral">Cliché Intra-oral</option>
                  <option value="Panoramique">Panoramique</option>
                  <option value="Rétro-alvéolaire">Rétro-alvéolaire</option>
                  <option value="Téléradiographie">Téléradiographie</option>
                  <option value="Photo Avant">Photo Avant</option>
                  <option value="Photo Après">Photo Après</option>
                  <option value="Ordonnance">Ordonnance (scan)</option>
                  <option value="Rapport médical">Rapport médical (scan)</option>
                  <option value="Compte-rendu">Compte-rendu (scan)</option>
                  <option value="Feuille de soins">Feuille de soins (scan)</option>
                  <option value="Document">Document scanné</option>
                </select>
                <input
                  type="text"
                  placeholder="Dent réf. (ex: 16)"
                  value={uploadToothRef}
                  onChange={(e) => setUploadToothRef(e.target.value)}
                  className="w-32 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 min-h-[40px]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAnnotateTargetImage(null);
                    setCaptureInitialMode('document');
                    setCaptureInitialCategory(
                      DOC_CATS.includes(uploadCategory) ? uploadCategory : 'Ordonnance'
                    );
                    setShowQuickCaptureModal(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors min-h-[40px]"
                >
                  <ScanLine className="h-3.5 w-3.5 shrink-0" />
                  <span>Scanner document (Caméra)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAnnotateTargetImage(null);
                    setCaptureInitialMode('imaging');
                    setCaptureInitialCategory(
                      DOC_CATS.includes(uploadCategory) ? 'Photo Clinique' : uploadCategory
                    );
                    setShowQuickCaptureModal(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#163B63] dark:bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500 transition-colors min-h-[40px]"
                >
                  <Camera className="h-3.5 w-3.5 shrink-0" />
                  <span>Caméra / Intra-oral</span>
                </button>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 min-h-[40px]">
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>Importer fichier</span>
                  <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
                </label>
              </div>
            </div>
          )}

          {/* Diagnostic Analysis Console & Document Viewer */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-4 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Documents &amp; Clichés ({filteredImaging.length})
                </h3>
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['all', `Tous (${imagingList.length})`],
                    [
                      'documents',
                      `Documents (${imagingList.filter((i) => DOC_CATS.includes(i.category)).length})`,
                    ],
                    [
                      'radios',
                      `Photos/Radios (${imagingList.filter((i) => !DOC_CATS.includes(i.category)).length})`,
                    ],
                  ] as const
                ).map(([fId, fLabel]) => (
                  <button
                    key={fId}
                    type="button"
                    onClick={() => setImagingFilter(fId)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      imagingFilter === fId
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {fLabel}
                  </button>
                ))}
              </div>
              {filteredImaging.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  <Camera className="h-6 w-6 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
                  Aucun élément dans cette catégorie. Utilisez la caméra ou l&apos;import ci-dessus.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {filteredImaging.map((img) => (
                    <div
                      key={img.id}
                      className={`rounded-lg border p-1.5 transition-colors ${
                        selectedImage?.id === img.id
                          ? 'border-sky-600 bg-sky-50 dark:bg-sky-950/60'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedImage(img);
                          setBrightness(100);
                          setContrast(100);
                          setZoom(1);
                          setInvertNegatoscope(false);
                        }}
                        className="w-full text-left"
                      >
                        <img
                          src={img.dataUrl}
                          alt={img.title}
                          referrerPolicy="no-referrer"
                          className="h-24 w-full rounded object-cover bg-slate-900"
                        />
                        <p className="mt-1 text-[11px] font-medium text-slate-900 dark:text-slate-100 truncate">
                          {img.title}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          {img.category}
                          {img.toothRef ? ` · #${img.toothRef}` : ''}
                          {' · '}
                          {formatDateFR(img.date)}
                        </p>
                      </button>
                      {imagingList.length >= 2 && (
                        <div className="mt-1.5 flex items-center gap-1 border-t border-slate-100 dark:border-slate-800 pt-1.5">
                          <button
                            type="button"
                            onClick={() => setCompareLeftId(img.id)}
                            className={`flex-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              compareLeftId === img.id
                                ? 'bg-[#163B63] dark:bg-sky-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                            }`}
                          >
                            Réf. A
                          </button>
                          <button
                            type="button"
                            onClick={() => setCompareRightId(img.id)}
                            className={`flex-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                              compareRightId === img.id
                                ? 'bg-[#1598C7] dark:bg-sky-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                            }`}
                          >
                            Suivi B
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-8 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <Sliders className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                  <span>Console d&apos;Analyse &amp; Visionneuse Document</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Luminosité</span>
                    <input
                      type="range"
                      min={50}
                      max={180}
                      value={brightness}
                      onChange={(e) => setBrightness(Number(e.target.value))}
                      className="w-20"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Contraste</span>
                    <input
                      type="range"
                      min={50}
                      max={200}
                      value={contrast}
                      onChange={(e) => setContrast(Number(e.target.value))}
                      className="w-20"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                    className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 p-1.5 hover:bg-slate-50 dark:hover:bg-slate-700"
                    title="Dézoomer"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                    className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 p-1.5 hover:bg-slate-50 dark:hover:bg-slate-700"
                    title="Zoomer"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setInvertNegatoscope((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium ${
                      invertNegatoscope
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Contrast className="h-3.5 w-3.5" />
                    <span>Inversion</span>
                  </button>
                </div>
              </div>

              {selectedImage && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {selectedImage.title}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {selectedImage.category}
                      {selectedImage.toothRef ? ` · Dent #${selectedImage.toothRef}` : ''}
                      {` · ${formatDateFR(selectedImage.date)}`}
                      {selectedImage.notes ? ` · ${selectedImage.notes}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handlePrintImagingItem(selectedImage)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <Printer className="h-3 w-3" />
                      <span>Imprimer A4</span>
                    </button>
                    <a
                      href={selectedImage.dataUrl}
                      download={`${selectedImage.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.jpg`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                    >
                      <Download className="h-3 w-3" />
                      <span>Télécharger</span>
                    </a>
                    {permissions.canUploadImaging && (
                      <button
                        type="button"
                        onClick={() => {
                          setAnnotateTargetImage(selectedImage);
                          setCaptureInitialMode(
                            DOC_CATS.includes(selectedImage.category) ? 'document' : 'imaging'
                          );
                          setShowQuickCaptureModal(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-2.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>Annoter</span>
                      </button>
                    )}
                    {canEditSelectedImage && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditImagingTarget(selectedImage);
                          setEditImagingForm({
                            title: selectedImage.title,
                            category: selectedImage.category,
                            toothRef: selectedImage.toothRef || '',
                            notes: selectedImage.notes || '',
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>Modifier</span>
                      </button>
                    )}
                    {canDeleteSelectedImage && (
                      <button
                        type="button"
                        onClick={() => setDeleteImagingTarget(selectedImage)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-2.5 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Supprimer</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex h-80 items-center justify-center overflow-hidden rounded-lg bg-slate-950 border border-slate-800 p-2">
                {selectedImage ? (
                  <img
                    src={selectedImage.dataUrl}
                    alt={selectedImage.title}
                    referrerPolicy="no-referrer"
                    style={{
                      transform: `scale(${zoom})`,
                      filter: `brightness(${brightness}%) contrast(${contrast}%) invert(${
                        invertNegatoscope ? 100 : 0
                      }%)`,
                    }}
                    className="max-h-full max-w-full object-contain transition-transform duration-150"
                  />
                ) : (
                  <p className="text-xs text-slate-400">
                    Sélectionnez un document ou cliché à gauche pour l&apos;afficher.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Side-by-Side & Split-Curtain Radiograph / Photo Comparator */}
          <ImagingComparePanel
            imagingList={imagingList}
            initialLeftId={compareLeftId}
            initialRightId={compareRightId}
          />
        </div>
        );
      })()}

      {activeTab === 'finance' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Plans de Traitement & Devis ({patientPlans.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveSection('treatment-plans')}
                  className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  Gérer les devis
                </button>
              </div>
              {patientPlans.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4">Aucun devis enregistré.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {patientPlans.map((pl) => (
                    <div key={pl.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          Devis N° {pl.quoteNumber} · {pl.status}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400 text-[11px]">
                          {pl.quoteDate ? `Du ${formatDateFR(pl.quoteDate)}` : ''}
                          {pl.validityDate ? ` · Valide jusqu'au ${formatDateFR(pl.validityDate)}` : ''}
                          {' · '}{pl.practitionerName}
                        </p>
                        {pl.rawActsText ? (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-line mt-1">
                            {pl.rawActsText}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{pl.title}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {formatMAD(pl.totalAmount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handlePrintTreatmentPlan(pl)}
                          title="Imprimer le devis"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                        >
                          <Printer className="h-3 w-3" />
                          <span>Imprimer</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Factures ({patientInvoices.length}) & Documents ({patientMedicalDocs.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveSection('documents')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Ordonnances & Documents</span>
                </button>
              </div>
              {patientInvoices.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4">Aucune facture émise.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {patientInvoices.map((inv) => (
                    <div key={inv.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          Facture {inv.invoiceNumber}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400 text-[11px]">
                          {formatDateFR(inv.issueDate)} · {inv.status}
                          {inv.practitionerName ? ` · ${inv.practitionerName}` : ''}
                        </p>
                        {inv.rawActsText && (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-line mt-1">
                            {inv.rawActsText}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">{formatMAD(inv.totalAmount)}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Payé : {formatMAD(Number(inv.paidAmount || 0) + Number(inv.insurancePaidAmount || 0))}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handlePrintInvoice(inv)}
                          title="Imprimer la facture"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                        >
                          <Printer className="h-3 w-3" />
                          <span>Imprimer</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Paiements & Documents médicaux du patient */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Encaissements Patient ({patientPayments.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveSection('payments')}
                  className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  Voir tous les paiements
                </button>
              </div>
              {patientPayments.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4">Aucun encaissement enregistré.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {patientPayments.map((pay) => (
                    <div
                      key={pay.id}
                      className="py-2.5 flex flex-wrap items-start justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {pay.actName || pay.receiptNumber}
                          </p>
                          {pay.payerType === 'Mutuelle' && (
                            <span className="rounded bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                              Mutuelle
                            </span>
                          )}
                          {pay.isAdvance && (
                            <span className="rounded bg-amber-50 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              Acompte
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {formatDateFR(pay.date)} · {pay.rawMethod || pay.method}
                          {pay.chequeNumber ? ` · Chq ${pay.chequeNumber}` : ''}
                          {pay.actCode ? ` · Code ${pay.actCode}` : ''}
                          {pay.enteredBy ? ` · Saisi par ${pay.enteredBy}` : ''}
                        </p>
                        {pay.notes && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate" title={pay.notes}>
                            Note : {pay.notes}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <p className={`font-semibold ${pay.amount < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                            {formatMAD(pay.amount)}
                          </p>
                          {pay.remainingBalance !== undefined && (
                            <p className="text-[10px] text-slate-500 dark:text-slate-400">
                              Reste : {formatMAD(pay.remainingBalance)}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {permissions.canCreateInvoicesAndPayments && (
                            <button
                              type="button"
                              onClick={() => openEditPatientPaymentModal(pay)}
                              title={`Modifier le paiement ${pay.receiptNumber}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
                            >
                              <Pencil className="h-3 w-3 shrink-0" />
                              <span>Modifier</span>
                            </button>
                          )}
                          {permissions.canViewFinancialTotals && (
                            <button
                              type="button"
                              onClick={() => printPatientPaymentReceipt(pay)}
                              title={`Imprimer le reçu ${pay.receiptNumber}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
                            >
                              <Printer className="h-3 w-3 shrink-0" />
                              <span>Reçu</span>
                            </button>
                          )}
                          {actualRole === 'titulaire' && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePatientPayment(pay)}
                              title={`Supprimer le paiement ${pay.receiptNumber}`}
                              aria-label={`Supprimer le paiement ${pay.receiptNumber}`}
                              className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-1.5 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/50 shrink-0"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Ordonnances, Certificats & Feuilles ({patientMedicalDocs.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveSection('documents')}
                  className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  Ouvrir Documents
                </button>
              </div>
              {patientMedicalDocs.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4">Aucun document médical associé.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {patientMedicalDocs.map((docItem) => (
                    <div key={docItem.id} className="py-2.5 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {docItem.docType} — {docItem.title}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {formatDateFR(docItem.date)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handlePrintMedicalDocument(docItem)}
                            title="Imprimer le document"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                          >
                            <Printer className="h-3 w-3" />
                            <span>Imprimer</span>
                          </button>
                        </div>
                      </div>
                      {(docItem.medicationsText || docItem.actsText || docItem.bodyText) && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-line">
                          {docItem.medicationsText || docItem.actsText || docItem.bodyText}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'sms' && (
        <div className="space-y-5">
          {/* Prochains RDV du patient & envoi manuel */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Prochains rendez-vous &amp; Rappels (SMS, WhatsApp, Appel)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Les rappels SMS automatiques s&apos;exécutent selon le délai configuré dans Paramètres. Vous pouvez aussi relancer par WhatsApp ou Appel.
                </p>
              </div>
              {permissions.canManageStaffAndSettings && (
                <button
                  type="button"
                  onClick={() => setActiveSection('settings')}
                  className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  Configurer les rappels SMS
                </button>
              )}
            </div>

            {patientUpcomingAppointments.length === 0 ? (
              <p className="py-4 text-xs text-slate-500 dark:text-slate-400">
                Aucun rendez-vous à venir programmé pour ce patient.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {patientUpcomingAppointments.map((apt) => {
                  const normalizedStatus = (apt.reminderStatus || '').toUpperCase();
                  const reminderAlreadySent =
                    normalizedStatus.startsWith('SMS') ||
                    normalizedStatus.startsWith('WHATSAPP') ||
                    normalizedStatus.startsWith('APPEL') ||
                    patientReminderHistory.some((r) => (r.notes || '').includes(`[RDV:${apt.id}]`));
                  const isBusy =
                    sendingAptAction === `${apt.id}:SMS` ||
                    sendingAptAction === `${apt.id}:WhatsApp` ||
                    sendingAptAction === `${apt.id}:Appel`;
                  return (
                    <div
                      key={apt.id}
                      className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">
                          {formatDateFR(apt.date)} à{' '}
                          <span className="font-mono tabular-nums">{apt.startTime}</span> · {apt.actType}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {apt.practitionerName} · {apt.chair} · Statut rappel :{' '}
                          <span
                            className={
                              reminderAlreadySent
                                ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                : 'font-medium text-amber-700 dark:text-amber-400'
                            }
                          >
                            {apt.reminderStatus || 'Non envoyé'}
                          </span>
                        </p>
                      </div>

                      {permissions.canManageRecalls && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleManualReminderSend(apt.id, 'SMS')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-2.5 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-60 whitespace-nowrap"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>
                              {sendingAptAction === `${apt.id}:SMS` ? 'Envoi...' : 'SMS'}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleManualReminderSend(apt.id, 'WhatsApp')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-60 whitespace-nowrap"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                            <span>WhatsApp</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleManualReminderSend(apt.id, 'Appel')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 px-2.5 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 disabled:opacity-60 whitespace-nowrap"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            <span>Appel</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Historique chronologique des rappels (SMS, WhatsApp, Appel) */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[#1598C7] dark:text-sky-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Historique des rappels — SMS, WhatsApp &amp; Appel ({patientReminderHistory.length})
              </h3>
            </div>

            {!permissions.canManageRecalls ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                L&apos;historique détaillé des rappels est accessible aux praticiens et au secrétariat.
              </p>
            ) : patientReminderHistory.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Aucun rappel enregistré pour ce patient pour le moment.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {patientReminderHistory.map((sms) => {
                  const messageBody = stripRecallAppointmentTag(sms.notes);
                  const isDelivered = sms.deliveryStatus === 'Délivré' || sms.deliveryStatus === 'Lu';
                  const isFailed = sms.deliveryStatus === 'Échec';
                  return (
                    <div key={sms.id} className="py-3.5 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                              sms.channel === 'WhatsApp'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : sms.channel === 'Appel'
                                ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                : 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
                            }`}
                          >
                            {sms.channel === 'WhatsApp' ? (
                              <MessageCircle className="h-3 w-3" />
                            ) : sms.channel === 'Appel' ? (
                              <Phone className="h-3 w-3" />
                            ) : (
                              <MessageSquare className="h-3 w-3" />
                            )}
                            <span>{sms.channel}</span>
                          </span>
                          <span className="font-mono text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatSentDateTimeFR(sms.lastSentAt || sms.dueDate)}
                          </span>
                          <span className="text-slate-300 dark:text-slate-600">·</span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {sms.reason}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                          <span className="text-slate-500 dark:text-slate-400">
                            {sms.patientPhone || selectedPatient.phone}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 font-sans font-semibold ${
                              isDelivered
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : isFailed
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {isDelivered ? (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            ) : (
                              <Clock className="h-3.5 w-3.5" />
                            )}
                            <span>{sms.status === 'Envoyé' ? sms.deliveryStatus : sms.status}</span>
                          </span>
                        </div>
                      </div>
                      {messageBody && (
                        <p className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                          « {messageBody} »
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'messages' && (
        <div className="space-y-4">
          {/* En-tête + Statut Webhook Meta + Actions */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Historique des messages WhatsApp (API Meta)
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Trace des messages WhatsApp envoyés manuellement via l&apos;API pour ce patient, avec accusés de réception Webhook (Envoyé / Délivré / Lu).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={syncingWaStatuses}
                  onClick={async () => {
                    setSyncingWaStatuses(true);
                    try {
                      const ids = patientWhatsAppApiMessages
                        .map((m) => m.providerMessageId || '')
                        .filter((id) => Boolean(id) && !id.startsWith('wa-api-'));
                      const res = await fetchWhatsAppMessageStatuses(ids);
                      if (res) {
                        setWaStatusesRes(res);
                        let updatedCount = 0;
                        const rank: Record<string, number> = {
                          'Non envoyé': 0,
                          Envoyé: 1,
                          Délivré: 2,
                          Lu: 3,
                          Échec: 4,
                        };
                        for (const msg of patientWhatsAppApiMessages) {
                          if (!msg.providerMessageId) continue;
                          const live = res.statuses[msg.providerMessageId];
                          if (!live) continue;
                          const nextDelivery: 'Envoyé' | 'Délivré' | 'Lu' | 'Échec' =
                            live.status === 'read'
                              ? 'Lu'
                              : live.status === 'delivered'
                              ? 'Délivré'
                              : live.status === 'failed'
                              ? 'Échec'
                              : 'Envoyé';
                          if (
                            nextDelivery !== msg.deliveryStatus &&
                            (nextDelivery === 'Échec' ||
                              (rank[nextDelivery] ?? 0) > (rank[msg.deliveryStatus] ?? 0))
                          ) {
                            await saveRecord(
                              'recalls',
                              msg.id,
                              { deliveryStatus: nextDelivery },
                              false
                            );
                            updatedCount += 1;
                          }
                        }
                        showToast(
                          updatedCount > 0
                            ? `${updatedCount} statut(s) WhatsApp mis à jour via Webhook Meta.`
                            : 'Statuts WhatsApp actualisés.',
                          'success'
                        );
                      } else {
                        showToast("Impossible de joindre le serveur pour les statuts Webhook.", 'error');
                      }
                    } finally {
                      setSyncingWaStatuses(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingWaStatuses ? 'animate-spin' : ''}`} />
                  <span>{syncingWaStatuses ? 'Actualisation...' : 'Actualiser les statuts'}</span>
                </button>
                <button
                  type="button"
                  disabled={!selectedPatient.phone?.trim()}
                  onClick={openWaComposeModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Envoyer message WhatsApp</span>
                </button>
              </div>
            </div>

            {/* État Webhook Meta */}
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                waStatusesRes?.webhookStatus.webhookConfigured
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                  : 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {waStatusesRes?.webhookStatus.webhookConfigured ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Clock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                )}
                <span>
                  {waStatusesRes?.webhookStatus.webhookConfigured
                    ? `Webhook Meta configuré — suivi en temps réel (Envoyé → Délivré → Lu)${
                        waStatusesRes.webhookStatus.lastWebhookAt
                          ? ` · Dernier callback : ${formatSentDateTimeFR(
                              waStatusesRes.webhookStatus.lastWebhookAt
                            )}`
                          : ''
                      }.`
                    : "Webhook Meta non configuré — les messages envoyés via l'API affichent le statut « Envoyé ». Configurez WHATSAPP_WEBHOOK_VERIFY_TOKEN et l'URL publique dans Paramètres → Messagerie pour suivre « Délivré » et « Lu »."}
                </span>
              </div>
              {!waStatusesRes?.webhookStatus.webhookConfigured && permissions.canManageStaffAndSettings && (
                <button
                  type="button"
                  onClick={() => setActiveSection('settings')}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-200 hover:bg-white"
                >
                  <Settings className="h-3 w-3" />
                  <span>Paramètres → Messagerie</span>
                </button>
              )}
            </div>

            {/* Compteurs rapides */}
            {(() => {
              const resolveLiveStatus = (msg: Recall): Recall['deliveryStatus'] => {
                const live = msg.providerMessageId
                  ? waStatusesRes?.statuses?.[msg.providerMessageId]
                  : undefined;
                if (!live) return msg.deliveryStatus;
                if (live.status === 'read') return 'Lu';
                if (live.status === 'delivered') {
                  return msg.deliveryStatus === 'Lu' ? 'Lu' : 'Délivré';
                }
                if (live.status === 'failed') return 'Échec';
                return msg.deliveryStatus === 'Non envoyé' ? 'Envoyé' : msg.deliveryStatus;
              };
              const counts = patientWhatsAppApiMessages.reduce(
                (acc, m) => {
                  const st = resolveLiveStatus(m);
                  if (st === 'Lu') acc.read += 1;
                  else if (st === 'Délivré') acc.delivered += 1;
                  else if (st === 'Échec') acc.failed += 1;
                  else acc.sent += 1;
                  return acc;
                },
                { sent: 0, delivered: 0, read: 0, failed: 0 }
              );

              return (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 px-3 py-2">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Total API</p>
                    <p className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {patientWhatsAppApiMessages.length}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 px-3 py-2">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Envoyés (✓)</p>
                    <p className="text-base font-bold font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {counts.sent}
                    </p>
                  </div>
                  <div className="rounded-lg border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 px-3 py-2">
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-400">Délivrés (✓✓)</p>
                    <p className="text-base font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                      {counts.delivered}
                    </p>
                  </div>
                  <div className="rounded-lg border border-sky-200/80 dark:border-sky-900/60 bg-sky-50/50 dark:bg-sky-950/20 px-3 py-2">
                    <p className="text-[11px] text-sky-700 dark:text-sky-400">
                      Lus (✓✓ bleu){counts.failed > 0 ? ` · ${counts.failed} échec` : ''}
                    </p>
                    <p className="text-base font-bold font-mono tabular-nums text-sky-700 dark:text-sky-300">
                      {counts.read}
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Liste chronologique des messages WhatsApp */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Journal chronologique ({displayedWhatsAppMessages.length})
              </h4>
              {patientWhatsAppFallbackCount > 0 && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWaFallbackLinks}
                    onChange={(e) => setIncludeWaFallbackLinks(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Inclure les liens wa.me ({patientWhatsAppFallbackCount})</span>
                </label>
              )}
            </div>

            {displayedWhatsAppMessages.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <MessageCircle className="h-8 w-8 mx-auto text-slate-300 dark:text-slate-600" />
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Aucun message WhatsApp envoyé via l&apos;API pour {selectedPatient.firstName} {selectedPatient.lastName}.
                </p>
                <p className="text-[11px] text-slate-400 dark:text-slate-500">
                  Utilisez le bouton « Envoyer message WhatsApp » ci-dessus ou depuis la vue Rendez-vous pour tracer vos envois API ici.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {displayedWhatsAppMessages.map((msg) => {
                  const messageBody = stripRecallAppointmentTag(msg.notes);
                  const live = msg.providerMessageId
                    ? waStatusesRes?.statuses?.[msg.providerMessageId]
                    : undefined;
                  const effectiveStatus: Recall['deliveryStatus'] = live
                    ? live.status === 'read'
                      ? 'Lu'
                      : live.status === 'delivered'
                      ? msg.deliveryStatus === 'Lu'
                        ? 'Lu'
                        : 'Délivré'
                      : live.status === 'failed'
                      ? 'Échec'
                      : msg.deliveryStatus === 'Non envoyé'
                      ? 'Envoyé'
                      : msg.deliveryStatus
                    : msg.deliveryStatus;

                  const isRead = effectiveStatus === 'Lu';
                  const isDelivered = effectiveStatus === 'Délivré';
                  const isSent = effectiveStatus === 'Envoyé';
                  const isFailed = effectiveStatus === 'Échec';

                  return (
                    <div
                      key={msg.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-4 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100/80 dark:bg-emerald-950/70 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                            <MessageCircle className="h-3 w-3" />
                            <span>{effectiveStatus === 'Non envoyé' ? 'WhatsApp (wa.me)' : 'WhatsApp API'}</span>
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {formatSentDateTimeFR(msg.lastSentAt || msg.dueDate)}
                          </span>
                          <span className="text-slate-300 dark:text-slate-600">·</span>
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {msg.reason}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {msg.patientPhone || selectedPatient.phone}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-[11px] font-semibold ${
                              isRead
                                ? 'border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                                : isDelivered
                                ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : isSent
                                ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                                : isFailed
                                ? 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {isRead || isDelivered ? (
                              <CheckCheck className="h-3.5 w-3.5" />
                            ) : isSent ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : isFailed ? (
                              <AlertTriangle className="h-3.5 w-3.5" />
                            ) : (
                              <Clock className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {effectiveStatus === 'Non envoyé' ? 'Lien wa.me' : effectiveStatus}
                            </span>
                          </span>
                        </div>
                      </div>

                      {messageBody && (
                        <div className="rounded-lg border border-emerald-200/70 dark:border-emerald-900/50 bg-[#E7FFDB] dark:bg-emerald-950/40 px-3.5 py-2.5 text-xs text-slate-800 dark:text-slate-100 leading-relaxed whitespace-pre-wrap">
                          {messageBody}
                        </div>
                      )}

                      {isFailed && live?.errorMessage && (
                        <p className="text-[11px] text-rose-700 dark:text-rose-300">
                          Erreur Meta {live.errorCode ? `(${live.errorCode}) ` : ''}: {live.errorMessage}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className={isSent || isDelivered || isRead ? 'font-medium text-slate-700 dark:text-slate-200' : ''}>
                            ✓ Envoyé{live?.sentAt ? ` (${formatSentDateTimeFR(live.sentAt)})` : ''}
                          </span>
                          <span className={isDelivered || isRead ? 'font-medium text-emerald-700 dark:text-emerald-300' : 'opacity-50'}>
                            ✓✓ Délivré{live?.deliveredAt ? ` (${formatSentDateTimeFR(live.deliveredAt)})` : ''}
                          </span>
                          <span className={isRead ? 'font-semibold text-sky-700 dark:text-sky-300' : 'opacity-50'}>
                            ✓✓ Lu{live?.readAt ? ` (${formatSentDateTimeFR(live.readAt)})` : ''}
                          </span>
                        </div>

                        {msg.providerMessageId && (
                          <button
                            type="button"
                            onClick={() => {
                              if (typeof navigator !== 'undefined' && navigator.clipboard) {
                                void navigator.clipboard.writeText(msg.providerMessageId || '');
                                setCopiedWamid(msg.id);
                                window.setTimeout(() => setCopiedWamid(null), 2000);
                              }
                            }}
                            title="Copier l'identifiant Meta (wamid)"
                            className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                          >
                            <Copy className="h-3 w-3" />
                            <span>
                              {copiedWamid === msg.id
                                ? 'ID copié'
                                : `ID ${msg.providerMessageId.slice(0, 18)}${
                                    msg.providerMessageId.length > 18 ? '…' : ''
                                  }`}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      {quoteTeeth && quoteTeeth.length > 0 && selectedPatient && (
        <OdontogramQuoteModal
          patient={selectedPatient}
          selectedTeeth={quoteTeeth}
          odontogram={selectedPatient.odontogram || {}}
          actsCatalog={actsCatalog}
          canSaveQuote={permissions.canCreatePlansAndQuotes}
          practitionerName={
            staffList.find(
              (s) =>
                s.uid === selectedPatient.assignedPractitionerId ||
                s.id === selectedPatient.assignedPractitionerId
            )?.displayName ||
            staffProfile?.displayName ||
            'Praticien'
          }
          onSaveAndPrint={handleSaveAndPrintOdontogramQuote}
          onPrintOnly={(title, items) => {
            setQuoteTeeth(null);
            openQuotePrintPreview(title, items);
          }}
          onClose={() => setQuoteTeeth(null)}
        />
      )}

      {showQuickCaptureModal && selectedPatient && user && (
        <QuickImagingCaptureModal
          patient={selectedPatient}
          userUid={user.uid}
          initialMode={captureInitialMode}
          initialCategory={captureInitialCategory}
          initialToothRef={uploadToothRef}
          initialImageToAnnotate={annotateTargetImage}
          onEnsurePatientExists={ensureCsvPatientSynced}
          onClose={() => {
            setShowQuickCaptureModal(false);
            setAnnotateTargetImage(null);
          }}
          onCaptured={(img) => setSelectedImage(img)}
          onOpenImagingTab={() => setActiveTab('imaging')}
          onLogActivity={(detail) => {
            const patientNameLabel =
              selectedPatient.fullName ||
              `${selectedPatient.firstName || ''} ${selectedPatient.lastName || ''}`.trim();
            void logActivity({
              category: 'clinique',
              title:
                captureInitialMode === 'document'
                  ? `Document scanné : ${patientNameLabel}`
                  : `Capture imagerie rapide : ${patientNameLabel}`,
              detail,
              section: 'patients',
              patientId: selectedPatient.id,
            });
          }}
          onToast={showToast}
        />
      )}

      {showPatientModal && (
        <PatientModal
          editing={!!editingPatient}
          saving={savingPatient}
          form={patientForm}
          setForm={setPatientForm}
          practitioners={practitioners}
          disablePractitionerSelect={actualRole === 'collaborateur'}
          canEditMedical={permissions.canEditOdontogramAndNotes || !editingPatient}
          onClose={() => setShowPatientModal(false)}
          onSubmit={handleSavePatient}
        />
      )}

      {showWaComposeModal && selectedPatient && (() => {
        const waPatientDisplayName =
          selectedPatient.fullName ||
          `${selectedPatient.firstName || ''} ${selectedPatient.lastName || ''}`.trim();
        return (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/55 dark:bg-slate-950/80 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Envoyer un message WhatsApp
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {waPatientDisplayName} ·{' '}
                  <span className="font-mono">{selectedPatient.phone}</span>
                </p>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setShowWaComposeModal(false)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmWaComposeSend} className="mt-4 space-y-3 text-xs">
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-emerald-900 dark:text-emerald-200">
                  {gatewayCapabilities.whatsappConfigured
                    ? 'Envoi direct via WhatsApp Business API (Meta)'
                    : 'Passerelle Meta non configurée : ouverture via lien wa.me'}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  {
                    label: 'Accueil / Contact',
                    text: `Bonjour ${waPatientDisplayName}, message du ${
                      clinicSettings?.clinicName || 'Cabinet Dentaire Dr. Sara Bchi'
                    }. Pour toute question, contactez-nous au ${
                      clinicSettings?.phone || '+212603710593'
                    }.`,
                  },
                  {
                    label: 'Suivi post-soin',
                    text: `Bonjour ${waPatientDisplayName}, nous espérons que vous vous portez bien suite à votre soin au ${
                      clinicSettings?.clinicName || 'Cabinet Dentaire Dr. Sara Bchi'
                    }. N'hésitez pas à nous appeler au ${
                      clinicSettings?.phone || '+212603710593'
                    } si besoin.`,
                  },
                  {
                    label: 'Contrôle semestriel',
                    text: `Bonjour ${waPatientDisplayName}, il est temps de planifier votre contrôle dentaire au ${
                      clinicSettings?.clinicName || 'Cabinet Dentaire Dr. Sara Bchi'
                    }. Contactez-nous au ${clinicSettings?.phone || '+212603710593'}.`,
                  },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setWaComposeText(preset.text)}
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Contenu du message
                </label>
                <textarea
                  rows={4}
                  value={waComposeText}
                  onChange={(e) => setWaComposeText(e.target.value)}
                  maxLength={900}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs leading-relaxed"
                />
              </div>

              <div>
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Prévisualisation WhatsApp
                </p>
                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-[#E7FFDB] dark:bg-emerald-950/50 px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                  {waComposeText.trim() || 'Saisissez un message...'}
                </div>
              </div>

              {waComposeError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-rose-700 dark:text-rose-300 space-y-1">
                  <p>{waComposeError}</p>
                  {selectedPatient.phone &&
                    (() => {
                      const backupUrl = buildWhatsAppUrl(
                        selectedPatient.phone,
                        waComposeText.trim()
                      );
                      return backupUrl ? (
                        <a
                          href={backupUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold underline text-emerald-700 dark:text-emerald-300"
                        >
                          Ouvrir manuellement sur WhatsApp (wa.me)
                        </a>
                      ) : null;
                    })()}
                </div>
              )}

              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowWaComposeModal(false)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={sendingWaCompose || !waComposeText.trim()}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 font-semibold text-white disabled:opacity-55 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {sendingWaCompose
                      ? 'Envoi...'
                      : gatewayCapabilities.whatsappConfigured
                      ? 'Envoyer via WhatsApp API'
                      : 'Ouvrir WhatsApp'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
        );
      })()}

      {showNoteModal && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingActId
                  ? noteForm.parentActId
                    ? 'Modifier le sous-acte clinique'
                    : "Modifier l'acte clinique"
                  : noteForm.parentActId
                  ? 'Ajouter un sous-acte clinique'
                  : 'Saisir un acte clinique'}
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => {
                  setShowNoteModal(false);
                  setEditingActId(null);
                  setEditingActSource(null);
                }}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveClinicalNote} className="mt-4 space-y-3 text-xs">
              <div className="rounded-lg border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 space-y-1.5">
                <label className="flex items-center gap-1.5 font-medium text-indigo-900 dark:text-indigo-200">
                  <CornerDownRight className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>Rattacher comme sous-acte à un acte déjà ajouté (optionnel)</span>
                </label>
                {editingActHasChildren ? (
                  <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                    Cet acte principal contient déjà des sous-actes. Modifiez ou détachez ses sous-actes avant de le rattacher à un autre acte.
                  </p>
                ) : (
                  <>
                    <select
                      value={noteForm.parentActId}
                      onChange={(e) => setNoteForm({ ...noteForm, parentActId: e.target.value })}
                      className="w-full rounded-lg border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 px-3 py-2"
                    >
                      <option value="">— Acte principal indépendant (aucun rattachement) —</option>
                      {eligibleParentActs.map((parentOption) => (
                        <option key={parentOption.id} value={parentOption.id}>
                          {`${parentOption.date ? formatDateFR(parentOption.date) : 'Sans date'} · ${parentOption.actName}${parentOption.tooth ? ` (Dent ${parentOption.tooth})` : ''}${permissions.canViewFinancialTotals ? ` · ${formatMAD(parentOption.price)}` : ''}`}
                        </option>
                      ))}
                    </select>
                    {noteForm.parentActId && (() => {
                      const selectedParent = unifiedPatientActs.find(
                        (a) => a.id === noteForm.parentActId
                      );
                      if (!selectedParent) return null;
                      return (
                        <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                          ↳ Sera enregistré sous : <strong>{selectedParent.actName}</strong>
                          {selectedParent.tooth ? ` (Dent #${selectedParent.tooth})` : ''}
                        </p>
                      );
                    })()}
                  </>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Modèle du catalogue (remplissage rapide)
                </label>
                <select
                  value={actsCatalog.some((a) => a.name === noteForm.actName) ? noteForm.actName : ''}
                  onChange={(e) => {
                    const act = actsCatalog.find((a) => a.name === e.target.value);
                    if (!act) return;
                    setNoteForm({
                      ...noteForm,
                      actName: act.name,
                      actCode: act.code || '',
                      amount: act.defaultPrice ?? noteForm.amount,
                    });
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  <option value="">— Libellé personnalisé ou sélectionner un acte —</option>
                  {actsCatalog.map((a) => (
                    <option key={a.id} value={a.name}>
                      {permissions.canViewFinancialTotals
                        ? `${a.code} — ${a.name} (${formatMAD(a.defaultPrice)})`
                        : `${a.code} — ${a.name}`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Code</label>
                  <input
                    value={noteForm.actCode}
                    onChange={(e) => setNoteForm({ ...noteForm, actCode: e.target.value })}
                    placeholder="C01"
                    maxLength={30}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Libellé de l&apos;acte *
                  </label>
                  <input
                    required
                    value={noteForm.actName}
                    onChange={(e) => setNoteForm({ ...noteForm, actName: e.target.value })}
                    maxLength={150}
                    placeholder="Ex: Détartrage complet, Couronne zircone..."
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={noteForm.date}
                    onChange={(e) => setNoteForm({ ...noteForm, date: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Date de réalisation
                  </label>
                  <input
                    type="date"
                    value={noteForm.realizationDate}
                    onChange={(e) => setNoteForm({ ...noteForm, realizationDate: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Statut</label>
                  <select
                    value={noteForm.status}
                    onChange={(e) =>
                      setNoteForm({
                        ...noteForm,
                        status: e.target.value as 'En attente' | 'En cours' | 'Fini',
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    <option value="En attente">En attente</option>
                    <option value="En cours">En cours</option>
                    <option value="Fini">Fini</option>
                  </select>
                </div>
              </div>

              <div className={`grid grid-cols-1 ${permissions.canViewFinancialTotals ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2.5`}>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Dent(s) (FDI)</label>
                  <input
                    value={noteForm.tooth}
                    onChange={(e) => setNoteForm({ ...noteForm, tooth: e.target.value })}
                    placeholder="Ex: 36 ou 14,15,16"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Faces</label>
                  <input
                    value={noteForm.faces}
                    onChange={(e) => setNoteForm({ ...noteForm, faces: e.target.value })}
                    placeholder="OMD"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
                  />
                </div>
                {permissions.canViewFinancialTotals && (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Tarif (MAD)</label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={noteForm.amount}
                      onChange={(e) => setNoteForm({ ...noteForm, amount: Number(e.target.value) })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                    />
                  </div>
                )}
              </div>

              {actualRole === 'titulaire' && practitioners.length > 0 && (
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Praticien</label>
                  <select
                    value={noteForm.practitionerId}
                    onChange={(e) => setNoteForm({ ...noteForm, practitionerId: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    {practitioners.map((pr) => (
                      <option key={pr.uid} value={pr.uid}>
                        {pr.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {!editingActId &&
                (() => {
                  const multiTeeth = noteForm.tooth
                    .split(/[\s,;]+/)
                    .map((t) => t.trim())
                    .filter(Boolean);
                  if (multiTeeth.length <= 1) return null;
                  return (
                    <label className="flex items-start gap-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/50 p-2.5 text-[11px] text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={splitActPerTooth}
                        onChange={(e) => setSplitActPerTooth(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                      />
                      <span>
                        Créer une ligne d&apos;acte distincte pour chacune des <strong>{multiTeeth.length} dents</strong> ({multiTeeth.join(', ')}) au tarif unitaire de {formatMAD(Number(noteForm.amount) || 0)}.
                      </span>
                    </label>
                  );
                })()}
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Matériaux utilisés</label>
                <input
                  value={noteForm.materials}
                  onChange={(e) => setNoteForm({ ...noteForm, materials: e.target.value })}
                  placeholder="Ex: Composite Filtek Z250 A2, Anesthésie Articaïne"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Compte-rendu d&apos;intervention</label>
                <textarea
                  rows={3}
                  value={noteForm.report}
                  onChange={(e) => setNoteForm({ ...noteForm, report: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingNote}
                  onClick={() => {
                    setShowNoteModal(false);
                    setEditingActId(null);
                    setEditingActSource(null);
                  }}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingNote}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingNote
                    ? 'Enregistrement...'
                    : editingActId
                    ? 'Enregistrer les modifications'
                    : "Enregistrer l'acte"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payActTarget && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto"
          onClick={() => !savingActPayment && setPayActTarget(null)}
        >
          <div
            className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Encaisser un paiement pour l&apos;acte
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {payActTarget.actName}
                  {payActTarget.tooth ? ` · Dent #${payActTarget.tooth}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                disabled={savingActPayment}
                onClick={() => setPayActTarget(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 text-xs tabular-nums">
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Honoraires</span>
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {formatMAD(payActTarget.price)}
                </strong>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Déjà reçu</span>
                <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                  {formatMAD(payActTarget.receivedAmount)}
                </strong>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Reste dû</span>
                <strong className="font-mono text-rose-700 dark:text-rose-400">
                  {formatMAD(payActTarget.remainingAmount)}
                </strong>
              </div>
            </div>

            {(() => {
              const linkedPaymentsForAct = patientPayments.filter(
                (p) =>
                  p.actIdRef === payActTarget.id ||
                  (payActTarget.linkedInvoice ? p.invoiceId === payActTarget.linkedInvoice.id : false)
              );
              if (linkedPaymentsForAct.length === 0) return null;
              return (
                <div className="mt-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2 text-xs">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Paiements déjà enregistrés ({linkedPaymentsForAct.length})
                  </p>
                  <div className="divide-y divide-slate-200/80 dark:divide-slate-700/80 max-h-36 overflow-y-auto">
                    {linkedPaymentsForAct.map((existingPay) => (
                      <div key={existingPay.id} className="py-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatMAD(existingPay.amount)}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">
                            {' '}· {formatDateFR(existingPay.date)} · {existingPay.method}
                            {existingPay.payerType === 'Mutuelle' ? ' (Mutuelle)' : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditPatientPaymentModal(existingPay)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Modifier</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => printPatientPaymentReceipt(existingPay)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            <Printer className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            <form onSubmit={(e) => void handleSaveActPayment(e, false)} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Montant (MAD) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    step="any"
                    required
                    value={actPayForm.amount}
                    onChange={(e) => setActPayForm({ ...actPayForm, amount: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Mode de règlement
                  </label>
                  <select
                    value={actPayForm.method}
                    onChange={(e) =>
                      setActPayForm({ ...actPayForm, method: e.target.value as PaymentMethod })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    <option value="Espèces">Espèces</option>
                    <option value="Carte bancaire">Carte bancaire</option>
                    <option value="Virement">Virement</option>
                    <option value="Chèque">Chèque</option>
                  </select>
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Date d&apos;encaissement
                  </label>
                  <input
                    type="date"
                    required
                    value={actPayForm.date}
                    onChange={(e) => setActPayForm({ ...actPayForm, date: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
              </div>

              {actPayForm.method === 'Chèque' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 border border-slate-200 dark:border-slate-700">
                  <input
                    required
                    placeholder="N° Chèque"
                    value={actPayForm.chequeNumber}
                    onChange={(e) => setActPayForm({ ...actPayForm, chequeNumber: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    required
                    placeholder="Banque"
                    value={actPayForm.bankName}
                    onChange={(e) => setActPayForm({ ...actPayForm, bankName: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                  />
                  <input
                    type="date"
                    value={actPayForm.chequeDepositDate}
                    onChange={(e) =>
                      setActPayForm({ ...actPayForm, chequeDepositDate: e.target.value })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <select
                  value={actPayForm.payerType}
                  onChange={(e) =>
                    setActPayForm({
                      ...actPayForm,
                      payerType: e.target.value as 'Patient' | 'Mutuelle',
                    })
                  }
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  <option value="Patient">Règlement Patient</option>
                  <option value="Mutuelle">Remboursement Mutuelle</option>
                </select>
                <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={actPayForm.isAdvance}
                    onChange={(e) => setActPayForm({ ...actPayForm, isAdvance: e.target.checked })}
                  />
                  <span>Acompte / Avance</span>
                </label>
              </div>

              <input
                placeholder="Notes ou référence du règlement..."
                value={actPayForm.notes}
                onChange={(e) => setActPayForm({ ...actPayForm, notes: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />

              {!payActTarget.linkedInvoice && (
                <p className="rounded-lg bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 px-3 py-2 text-[11px] text-sky-800 dark:text-sky-200">
                  Une facture numérotée sera automatiquement associée à cet acte lors de l&apos;encaissement.
                </p>
              )}

              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingActPayment}
                  onClick={() => setPayActTarget(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={savingActPayment}
                  onClick={(e) => void handleSaveActPayment(e, true)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 disabled:opacity-60 whitespace-nowrap"
                >
                  <Printer className="h-3.5 w-3.5 shrink-0" />
                  <span>Valider &amp; Imprimer reçu</span>
                </button>
                <button
                  type="submit"
                  disabled={savingActPayment}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <CreditCard className="h-3.5 w-3.5 shrink-0" />
                  <span>{savingActPayment ? 'Validation...' : 'Valider le paiement'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingPatientPayment && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto"
          onClick={() => !savingPatientPaymentEdit && setEditingPatientPayment(null)}
        >
          <div
            className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Modifier le paiement {editingPatientPayment.receiptNumber}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedPatient.firstName} {selectedPatient.lastName}
                  {editingPatientPayment.actName ? ` · ${editingPatientPayment.actName}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                disabled={savingPatientPaymentEdit}
                onClick={() => setEditingPatientPayment(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveEditPatientPayment(e)} className="mt-4 space-y-3 text-xs">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">
                  Montant initial : <strong className="text-slate-900 dark:text-slate-100 font-mono">{formatMAD(editingPatientPayment.amount)}</strong>
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Nouveau montant :{' '}
                  <strong className="text-emerald-700 dark:text-emerald-400 font-mono">
                    {formatMAD(Number(editPatientPayForm.amount) || 0)}
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Montant (MAD) *
                  </label>
                  <input
                    type="number"
                    min={editingPatientPayment.amount < 0 ? undefined : 0.01}
                    step="any"
                    required
                    value={editPatientPayForm.amount}
                    onChange={(e) =>
                      setEditPatientPayForm({
                        ...editPatientPayForm,
                        amount: Number(e.target.value),
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Mode de règlement
                  </label>
                  <select
                    value={editPatientPayForm.method}
                    onChange={(e) =>
                      setEditPatientPayForm({
                        ...editPatientPayForm,
                        method: e.target.value as PaymentMethod,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    <option value="Espèces">Espèces</option>
                    <option value="Carte bancaire">Carte bancaire</option>
                    <option value="Virement">Virement</option>
                    <option value="Chèque">Chèque</option>
                    <option value="Solde Portefeuille">Solde Portefeuille</option>
                  </select>
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Date d&apos;encaissement *
                  </label>
                  <input
                    type="date"
                    required
                    value={editPatientPayForm.date}
                    onChange={(e) =>
                      setEditPatientPayForm({ ...editPatientPayForm, date: e.target.value })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
              </div>

              {editPatientPayForm.method === 'Chèque' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 border border-slate-200 dark:border-slate-700">
                  <input
                    placeholder="N° Chèque"
                    value={editPatientPayForm.chequeNumber}
                    onChange={(e) =>
                      setEditPatientPayForm({
                        ...editPatientPayForm,
                        chequeNumber: e.target.value,
                      })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    placeholder="Banque"
                    value={editPatientPayForm.bankName}
                    onChange={(e) =>
                      setEditPatientPayForm({ ...editPatientPayForm, bankName: e.target.value })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5"
                  />
                  <input
                    type="date"
                    value={editPatientPayForm.chequeDepositDate}
                    onChange={(e) =>
                      setEditPatientPayForm({
                        ...editPatientPayForm,
                        chequeDepositDate: e.target.value,
                      })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1.5 font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <select
                  value={editPatientPayForm.payerType}
                  onChange={(e) =>
                    setEditPatientPayForm({
                      ...editPatientPayForm,
                      payerType: e.target.value as 'Patient' | 'Mutuelle',
                    })
                  }
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  <option value="Patient">Règlement Patient</option>
                  <option value="Mutuelle">Remboursement Mutuelle</option>
                </select>
                <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={editPatientPayForm.isAdvance}
                    onChange={(e) =>
                      setEditPatientPayForm({
                        ...editPatientPayForm,
                        isAdvance: e.target.checked,
                      })
                    }
                  />
                  <span>Acompte / Avance</span>
                </label>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Notes / référence
                </label>
                <input
                  maxLength={250}
                  placeholder="Notes ou référence du règlement..."
                  value={editPatientPayForm.notes}
                  onChange={(e) =>
                    setEditPatientPayForm({ ...editPatientPayForm, notes: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>

              <p className="rounded-lg bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800 px-3 py-2 text-[11px] text-sky-800 dark:text-sky-200">
                La modification met automatiquement à jour le solde de l&apos;acte, de la facture liée et du dossier patient.
              </p>

              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingPatientPaymentEdit}
                  onClick={() => setEditingPatientPayment(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingPatientPaymentEdit}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>{savingPatientPaymentEdit ? 'Enregistrement...' : 'Enregistrer les modifications'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(confirmDeletePatientPayment)}
        tone="danger"
        title={
          confirmDeletePatientPayment
            ? `Supprimer l'encaissement ${confirmDeletePatientPayment.receiptNumber} ?`
            : 'Supprimer ?'
        }
        description={
          confirmDeletePatientPayment
            ? `L'encaissement de ${formatMAD(confirmDeletePatientPayment.amount)} (${confirmDeletePatientPayment.actName || confirmDeletePatientPayment.receiptNumber}) sera supprimé définitivement et les soldes facture / acte seront recalculés.`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={deletingPatientPayment}
        onCancel={() => setConfirmDeletePatientPayment(null)}
        onConfirm={() => {
          if (confirmDeletePatientPayment) void handleConfirmDeletePatientPayment();
        }}
      />

      {deleteActTarget && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto"
          onClick={() => !deletingAct && setDeleteActTarget(null)}
        >
          <div
            className="my-auto w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xl space-y-4 text-xs max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 shrink-0">
                  <Trash2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Supprimer cet acte clinique ?
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Cette action retirera l&apos;acte du dossier patient.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                disabled={deletingAct}
                onClick={() => setDeleteActTarget(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 space-y-1">
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                {deleteActTarget.actName}
              </p>
              <p className="text-slate-600 dark:text-slate-300">
                {deleteActTarget.date ? formatDateFR(deleteActTarget.date) : 'Date non définie'}
                {deleteActTarget.tooth ? ` · Dent #${deleteActTarget.tooth}` : ''}
                {permissions.canViewFinancialTotals ? ` · ${formatMAD(deleteActTarget.price)}` : ''}
              </p>
              {deleteActTarget.linkedInvoiceNumber && (
                <p className="text-amber-700 dark:text-amber-400 pt-1">
                  Note : la facture associée ({deleteActTarget.linkedInvoiceNumber}) restera consultable dans Factures.
                </p>
              )}
              {(deleteActTarget.subActsCount || 0) > 0 && (
                <p className="text-indigo-700 dark:text-indigo-300 pt-1">
                  Attention : cet acte contient {deleteActTarget.subActsCount} sous-acte
                  {(deleteActTarget.subActsCount || 0) > 1 ? 's' : ''}. Ils seront conservés en tant qu&apos;actes indépendants.
                </p>
              )}
            </div>

            <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={deletingAct}
                onClick={() => setDeleteActTarget(null)}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={deletingAct}
                onClick={() => void handleConfirmDeleteAct()}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 font-medium text-white hover:bg-rose-700 disabled:opacity-60 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>{deletingAct ? 'Suppression...' : 'Confirmer la suppression'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modale Modifier un document / cliché */}
      {editImagingTarget && (
        <div
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto"
          onClick={() => !savingImagingEdit && setEditImagingTarget(null)}
        >
          <div
            className="my-auto w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xl space-y-4 text-xs max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Modifier les informations du document
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                disabled={savingImagingEdit}
                onClick={() => setEditImagingTarget(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveImagingEdit} className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Titre / Libellé *
                </label>
                <input
                  required
                  maxLength={150}
                  value={editImagingForm.title}
                  onChange={(e) => setEditImagingForm({ ...editImagingForm, title: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Catégorie
                  </label>
                  <select
                    value={editImagingForm.category}
                    onChange={(e) =>
                      setEditImagingForm({
                        ...editImagingForm,
                        category: e.target.value as ImagingCategory,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    <option value="Photo Clinique">Photo Clinique</option>
                    <option value="Cliché Intra-oral">Cliché Intra-oral</option>
                    <option value="Panoramique">Panoramique</option>
                    <option value="Rétro-alvéolaire">Rétro-alvéolaire</option>
                    <option value="Téléradiographie">Téléradiographie</option>
                    <option value="Photo Avant">Photo Avant</option>
                    <option value="Photo Après">Photo Après</option>
                    <option value="Ordonnance">Ordonnance</option>
                    <option value="Rapport médical">Rapport médical</option>
                    <option value="Compte-rendu">Compte-rendu</option>
                    <option value="Feuille de soins">Feuille de soins</option>
                    <option value="Document">Document</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Dent réf. (optionnel)
                  </label>
                  <input
                    maxLength={30}
                    value={editImagingForm.toothRef}
                    onChange={(e) => setEditImagingForm({ ...editImagingForm, toothRef: e.target.value })}
                    placeholder="Ex: 16"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Observations / Notes
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={editImagingForm.notes}
                  onChange={(e) => setEditImagingForm({ ...editImagingForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingImagingEdit}
                  onClick={() => setEditImagingTarget(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingImagingEdit}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingImagingEdit ? 'Enregistrement...' : 'Confirmer la modification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(deletePatientTarget)}
        title="Supprimer ce dossier patient ?"
        subtitle={
          deletePatientTarget
            ? `${deletePatientTarget.firstName} ${deletePatientTarget.lastName} · ${deletePatientTarget.fileNumber}`
            : undefined
        }
        description="Cette action supprime définitivement la fiche patient de l'annuaire actif."
        tone="danger"
        confirmLabel="Confirmer la suppression"
        busy={deletingPatient}
        onConfirm={handleConfirmDeletePatient}
        onCancel={() => setDeletePatientTarget(null)}
      />

      <ConfirmActionModal
        open={Boolean(deleteImagingTarget)}
        title="Supprimer ce document / cliché ?"
        subtitle={
          deleteImagingTarget
            ? `${deleteImagingTarget.category} · ${deleteImagingTarget.title}`
            : undefined
        }
        description="Le fichier scanné ou cliché sera retiré définitivement du dossier patient."
        tone="danger"
        confirmLabel="Confirmer la suppression"
        busy={deletingImaging}
        onConfirm={handleConfirmDeleteImaging}
        onCancel={() => setDeleteImagingTarget(null)}
      />

      <ConfirmActionModal
        open={Boolean(confirmFinishActTarget)}
        title="Confirmer la réalisation de cet acte ?"
        subtitle={
          confirmFinishActTarget
            ? `${confirmFinishActTarget.actName}${confirmFinishActTarget.tooth ? ` · Dent #${confirmFinishActTarget.tooth}` : ''}`
            : undefined
        }
        description="Le statut de cet acte clinique passera à « Fini » dans le dossier patient."
        tone="primary"
        confirmLabel="Confirmer (Fini)"
        busy={confirmingFinishAct}
        onConfirm={handleConfirmMarkActFini}
        onCancel={() => setConfirmFinishActTarget(null)}
      />
    </div>
  );
};

interface PatientModalProps {
  editing: boolean;
  saving?: boolean;
  form: {
    firstName: string;
    lastName: string;
    birthDate: string;
    cin: string;
    profession: string;
    phone: string;
    email: string;
    address: string;
    referringDoctor: string;
    insuranceType: InsuranceType;
    insuranceNumber: string;
    coverageRate: number;
    assignedPractitionerId: string;
    cardiovascular: boolean;
    diabetes: boolean;
    hemophilia: boolean;
    pregnancy: boolean;
    drugAllergies: string;
    chronicConditions: string;
    anamnesisNotes: string;
    hasCriticalAlert: boolean;
    alertSummary: string;
  };
  setForm: React.Dispatch<React.SetStateAction<PatientModalProps['form']>>;
  practitioners: Array<{ uid: string; displayName: string }>;
  disablePractitionerSelect: boolean;
  canEditMedical: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

const PatientModal: React.FC<PatientModalProps> = ({
  editing,
  saving = false,
  form,
  setForm,
  practitioners,
  disablePractitionerSelect,
  canEditMedical,
  onClose,
  onSubmit,
}) => (
  <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
    <div className="my-auto w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {editing ? 'Modifier la fiche patient' : 'Nouveau Dossier Patient'}
        </h3>
        <button
          type="button"
          aria-label="Fermer"
          onClick={onClose}
          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={onSubmit} className="mt-4 space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Prénom *</label>
            <input
              required
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Nom *</label>
            <input
              required
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Téléphone</label>
            <input
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="+212 6..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">CIN / Pièce d'identité</label>
            <input
              value={form.cin}
              onChange={(e) => setForm({ ...form, cin: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
            />
          </div>
          <div className="min-w-0">
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date de naissance</label>
            <input
              type="date"
              value={form.birthDate}
              onChange={(e) => setForm({ ...form, birthDate: e.target.value })}
              className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Profession</label>
            <input
              value={form.profession}
              onChange={(e) => setForm({ ...form, profession: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Couverture Médicale</label>
            <select
              value={form.insuranceType}
              onChange={(e) => setForm({ ...form, insuranceType: e.target.value as InsuranceType })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              <option value="AMO">AMO</option>
              <option value="CNSS">CNSS</option>
              <option value="CNOPS">CNOPS</option>
              <option value="Mutuelle Privée">Mutuelle Privée</option>
              <option value="Aucune">Aucune</option>
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">N° Immatriculation</label>
            <input
              value={form.insuranceNumber}
              onChange={(e) => setForm({ ...form, insuranceNumber: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Taux de couverture (%)</label>
            <input
              type="number"
              min={0}
              max={100}
              value={form.coverageRate}
              onChange={(e) => setForm({ ...form, coverageRate: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Adresse</label>
            <input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Praticien référent attribué</label>
            <select
              disabled={disablePractitionerSelect}
              value={form.assignedPractitionerId}
              onChange={(e) => setForm({ ...form, assignedPractitionerId: e.target.value })}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 disabled:opacity-60"
            >
              {practitioners.map((pr) => (
                <option key={pr.uid} value={pr.uid}>
                  {pr.displayName}
                </option>
              ))}
            </select>
          </div>
        </div>

        {canEditMedical && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-slate-900 dark:text-slate-100">Anamnèse & Alertes Médicales Critiques</p>
              <label className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-300 font-medium">
                <input
                  type="checkbox"
                  checked={form.hasCriticalAlert}
                  onChange={(e) => setForm({ ...form, hasCriticalAlert: e.target.checked })}
                />
                <span>Bandeau d'alerte critique</span>
              </label>
            </div>
            <div className="flex flex-wrap gap-4 text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={form.cardiovascular}
                  onChange={(e) => setForm({ ...form, cardiovascular: e.target.checked })}
                />
                <span>Antécédents cardiovasculaires / HTA</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={form.diabetes}
                  onChange={(e) => setForm({ ...form, diabetes: e.target.checked })}
                />
                <span>Diabète</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={form.hemophilia}
                  onChange={(e) => setForm({ ...form, hemophilia: e.target.checked })}
                />
                <span>Hémophilie / Anticoagulants</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={form.pregnancy}
                  onChange={(e) => setForm({ ...form, pregnancy: e.target.checked })}
                />
                <span>Grossesse</span>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                placeholder="Allergies médicamenteuses (ex: Pénicilline)"
                value={form.drugAllergies}
                onChange={(e) => setForm({ ...form, drugAllergies: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
              <input
                placeholder="Résumé alerte prioritaire bandeau rouge"
                value={form.alertSummary}
                onChange={(e) => setForm({ ...form, alertSummary: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={saving}
            className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
          >
            {saving ? 'Enregistrement...' : 'Enregistrer le dossier'}
          </button>
        </div>
      </form>
    </div>
  </div>
);
