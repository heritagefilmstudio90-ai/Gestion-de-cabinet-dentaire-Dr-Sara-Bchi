import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Plus,
  Search,
  Send,
  Trash2,
  UserCheck,
  X,
  CheckCircle2,
  AlertCircle,
  FileText,
  Phone,
  PhoneCall,
  MessageCircle,
  MessageSquare,
  Pencil,
  RotateCcw,
} from 'lucide-react';
import { useClinic } from '../context/ClinicContext';
import { addDaysISO, computeWaitingMinutes, formatDateFR, generateSafeId, todayISO } from '../lib/formatters';
import { fetchSystemHealth, SystemHealthReport } from '../lib/smsGateway';
import {
  buildWhatsAppUrl,
  formatSmsReminderMessage,
  normalizePhoneDigitsForWhatsApp,
  REMINDER_TEMPLATE_PRESETS,
  resolveSmsReminderSettings,
} from '../lib/smsReminders';
import { Appointment, AppointmentStatus, canAccessSection } from '../types/dental';
import { AccessDeniedView } from './AccessDeniedView';
import { ConfirmActionModal } from './ConfirmActionModal';
import { PatientsView } from './PatientsView';

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function formatHourSlot(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function shiftMonthISO(isoDate: string, deltaMonths: number): string {
  const [yRaw, mRaw, dRaw] = isoDate.split('-').map(Number);
  const y = Number.isFinite(yRaw) ? yRaw : new Date().getFullYear();
  const m = Number.isFinite(mRaw) ? mRaw : new Date().getMonth() + 1;
  const d = Number.isFinite(dRaw) ? dRaw : 1;
  const targetFirst = new Date(y, m - 1 + deltaMonths, 1);
  const maxDay = new Date(targetFirst.getFullYear(), targetFirst.getMonth() + 1, 0).getDate();
  const clampedDay = Math.min(d, maxDay);
  return `${targetFirst.getFullYear()}-${String(targetFirst.getMonth() + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const STATUS_OPTIONS: AppointmentStatus[] = [
  'En attente',
  'Confirmé',
  "Arrivé en salle d'attente",
  'Au fauteuil',
  'Terminé',
  'Absent',
  'Annulé',
];

const STATUS_STYLE: Record<AppointmentStatus, string> = {
  'En attente': 'text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800',
  Confirmé: 'text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800',
  "Arrivé en salle d'attente": 'text-sky-800 dark:text-sky-200 bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800',
  'Au fauteuil': 'text-indigo-800 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800',
  Terminé: 'text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
  Absent: 'text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800',
  Annulé: 'text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800',
};

export const AppointmentsView: React.FC = () => {
  const {
    user,
    actualRole,
    activeRole,
    staffList,
    patients,
    appointments,
    bookingRequests,
    actsCatalog,
    clinicSettings,
    permissions,
    agendaFocus,
    clearAgendaFocus,
    saveRecord,
    removeRecord,
    gatewayCapabilities,
    sendAppointmentReminder,
    logActivity,
    showToast,
  } = useClinic();

  const [selectedDate, setSelectedDate] = useState<string>(todayISO());
  const [viewMode, setViewMode] = useState<'jour' | 'semaine' | 'mois' | 'prereservations'>('jour');
  const [groupBy, setGroupBy] = useState<'practitioner' | 'chair'>('practitioner');
  const [filterPractitioner, setFilterPractitioner] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchDropdownOpen, setSearchDropdownOpen] = useState<boolean>(false);
  const [selectedAptId, setSelectedAptId] = useState<string | null>(null);
  const [inlineDossierPatientId, setInlineDossierPatientId] = useState<string | null>(null);
  const [showMobileGrid, setShowMobileGrid] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [editingApt, setEditingApt] = useState<Appointment | null>(null);
  const [modalPatientSearch, setModalPatientSearch] = useState<string>('');
  const [modalPatientPickerOpen, setModalPatientPickerOpen] = useState<boolean>(false);
  const modalPatientSearchRef = useRef<HTMLInputElement | null>(null);
  const [pendingAptConfirm, setPendingAptConfirm] = useState<
    | { kind: 'status'; apt: Appointment; nextStatus: AppointmentStatus }
    | { kind: 'delete-apt'; apt: Appointment }
    | { kind: 'booking-decision'; reqId: string; patientName: string; decision: 'Validé' | 'Refusé' }
    | { kind: 'delete-booking'; reqId: string; patientName: string }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [showBookingForm, setShowBookingForm] = useState(false);
  const [savingApt, setSavingApt] = useState(false);
  const [savingBooking, setSavingBooking] = useState(false);
  const [busyAptId, setBusyAptId] = useState<string | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [sendingReminderKey, setSendingReminderKey] = useState<string | null>(null);
  const [reminderDraft, setReminderDraft] = useState<string>('');
  const [systemHealth, setSystemHealth] = useState<SystemHealthReport | null>(null);
  const [whatsappPreviewApt, setWhatsappPreviewApt] = useState<Appointment | null>(null);
  const [whatsappPreviewText, setWhatsappPreviewText] = useState<string>('');
  const [whatsappPreviewMode, setWhatsappPreviewMode] = useState<'text' | 'template'>('text');
  const [whatsappPreviewError, setWhatsappPreviewError] = useState<string | null>(null);
  const [sendingWhatsappModal, setSendingWhatsappModal] = useState(false);

  useEffect(() => {
    void fetchSystemHealth().then(setSystemHealth);
  }, []);

  useEffect(() => {
    if (!agendaFocus) return;
    setSelectedDate(agendaFocus.date);
    setViewMode('jour');
    if (agendaFocus.appointmentId) {
      setSelectedAptId(agendaFocus.appointmentId);
    }
    clearAgendaFocus();
  }, [agendaFocus, clearAgendaFocus]);

  useEffect(() => {
    setPendingAptConfirm(null);
  }, [selectedAptId, selectedDate]);

  useEffect(() => {
    if (!permissions.canManageBookingRequests && viewMode === 'prereservations') {
      setViewMode('jour');
    }
  }, [permissions.canManageBookingRequests, viewMode]);

  const [formState, setFormState] = useState({
    patientId: '',
    practitionerId: '',
    chair: clinicSettings?.chairs?.[0] || 'Fauteuil 1',
    date: todayISO(),
    startTime: '09:00',
    durationMinutes: 30,
    actType: actsCatalog[0]?.name || 'Consultation & Bilan complet',
    status: 'Confirmé' as AppointmentStatus,
    notes: '',
    isUrgent: false,
  });

  const [bookingForm, setBookingForm] = useState({
    patientName: '',
    phone: '',
    preferredDate: addDaysISO(todayISO(), 1),
    preferredSlot: 'Matin (09:00 - 13:00)',
    reason: '',
  });

  const practitioners = useMemo(
    () =>
      staffList.filter(
        (s) => s.active && (s.role === 'titulaire' || s.role === 'collaborateur')
      ),
    [staffList]
  );

  const chairs = clinicSettings?.chairs || ['Fauteuil 1', 'Fauteuil 2', 'Fauteuil 3'];

  const patientById = useMemo(() => {
    const map = new Map<string, (typeof patients)[number]>();
    for (const p of patients) {
      map.set(p.id, p);
    }
    return map;
  }, [patients]);

  const patientPhoneById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of patients) {
      if (p.phone) map.set(p.id, p.phone);
    }
    return map;
  }, [patients]);

  const filteredAppointments = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    return appointments.filter((apt) => {
      if (filterPractitioner !== 'all' && apt.practitionerId !== filterPractitioner) return false;
      if (filterStatus !== 'all' && apt.status !== filterStatus) return false;
      if (q) {
        const linkedPat = patientById.get(apt.patientId);
        const livePatName = linkedPat
          ? linkedPat.fullName || `${linkedPat.firstName} ${linkedPat.lastName}`.trim()
          : '';
        const haystack = normalizeSearchText(
          `${apt.patientName} ${livePatName} ${apt.patientPhone || ''} ${linkedPat?.fileNumber || ''} ${linkedPat?.phone || ''} ${apt.actType} ${apt.practitionerName}`
        );
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [appointments, filterPractitioner, filterStatus, searchQuery, patientById]);

  const quickSearchMatches = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    if (!q) {
      return {
        appointments: [] as Appointment[],
        patients: [] as typeof patients,
      };
    }
    const today = todayISO();
    const matchedAppointments = filteredAppointments
      .slice()
      .sort((a, b) => {
        const aFuture = a.date >= today ? 0 : 1;
        const bFuture = b.date >= today ? 0 : 1;
        if (aFuture !== bFuture) return aFuture - bFuture;
        if (aFuture === 0) {
          return `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`);
        }
        return `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`);
      })
      .slice(0, 8);

    const matchedPatients = patients
      .filter((p) => {
        const haystack = normalizeSearchText(
          `${p.firstName} ${p.lastName} ${p.lastName} ${p.firstName} ${p.fileNumber || ''} ${p.phone || ''} ${p.cin || ''}`
        );
        return haystack.includes(q);
      })
      .slice(0, 6);

    return {
      appointments: matchedAppointments,
      patients: matchedPatients,
    };
  }, [searchQuery, filteredAppointments, patients]);

  const modalFilteredPatients = useMemo(() => {
    const q = normalizeSearchText(modalPatientSearch);
    if (!q) return patients.slice(0, 12);
    return patients
      .filter((p) => {
        const haystack = normalizeSearchText(
          `${p.firstName} ${p.lastName} ${p.lastName} ${p.firstName} ${p.fileNumber || ''} ${p.phone || ''} ${p.cin || ''}`
        );
        return haystack.includes(q);
      })
      .slice(0, 15);
  }, [patients, modalPatientSearch]);

  const selectedModalPatient = useMemo(
    () => (formState.patientId ? patientById.get(formState.patientId) || null : null),
    [formState.patientId, patientById]
  );

  const dayAppointments = useMemo(
    () =>
      filteredAppointments
        .filter((a) => a.date === selectedDate)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [filteredAppointments, selectedDate]
  );

  const selectedApt = useMemo(
    () => appointments.find((a) => a.id === selectedAptId) || dayAppointments[0] || null,
    [appointments, selectedAptId, dayAppointments]
  );

  const resolvedSmsSettings = useMemo(
    () => resolveSmsReminderSettings(clinicSettings),
    [clinicSettings]
  );
  const smsTemplate = resolvedSmsSettings.template;

  const defaultSelectedAptMessage = useMemo(() => {
    if (!selectedApt) return '';
    return formatSmsReminderMessage(smsTemplate, selectedApt, clinicSettings);
  }, [selectedApt, smsTemplate, clinicSettings]);

  useEffect(() => {
    setReminderDraft(defaultSelectedAptMessage);
  }, [selectedApt?.id, defaultSelectedAptMessage]);

  const getAptPhone = (apt: Appointment): string =>
    (patientPhoneById.get(apt.patientId) || apt.patientPhone || '').trim();

  const getAptPatientName = (apt: Appointment): string => {
    const linkedPat = patientById.get(apt.patientId);
    if (!linkedPat) return apt.patientName;
    return (
      linkedPat.fullName ||
      `${linkedPat.firstName} ${linkedPat.lastName}`.trim() ||
      apt.patientName
    );
  };

  const effectiveMetaTemplateName = (
    resolvedSmsSettings.whatsappTemplateName ||
    systemHealth?.whatsappGateway?.templateName ||
    ''
  ).trim();
  const effectiveMetaTemplateLang = (
    resolvedSmsSettings.whatsappTemplateLang ||
    systemHealth?.whatsappGateway?.templateLang ||
    'fr'
  ).trim();
  const effectiveMetaTemplateNoParams = Boolean(
    resolvedSmsSettings.whatsappTemplateNoParams ||
      systemHealth?.whatsappGateway?.templateNoParams ||
      effectiveMetaTemplateName.toLowerCase() === 'hello_world'
  );
  const isWhatsAppApiConfigured = Boolean(
    gatewayCapabilities.whatsappConfigured || systemHealth?.whatsappGateway?.configured
  );

  const openWhatsAppPreviewModal = (apt: Appointment, initialMessage?: string) => {
    if (!permissions.canManageRecalls) return;
    const phone = getAptPhone(apt);
    if (!phone) {
      showToast(`Aucun numéro de téléphone enregistré pour ${apt.patientName}.`, 'error');
      return;
    }
    const defaultMsg =
      initialMessage?.trim() || formatSmsReminderMessage(smsTemplate, apt, clinicSettings);
    setWhatsappPreviewApt(apt);
    setWhatsappPreviewText(defaultMsg);
    setWhatsappPreviewMode(
      resolvedSmsSettings.whatsappTemplateMode === 'template' && Boolean(effectiveMetaTemplateName)
        ? 'template'
        : 'text'
    );
    setWhatsappPreviewError(null);
  };

  const handleConfirmSendWhatsAppModal = async () => {
    if (!whatsappPreviewApt || sendingWhatsappModal) return;
    const trimmed = whatsappPreviewText.trim();
    if (!trimmed) {
      setWhatsappPreviewError('Veuillez saisir le contenu du message avant envoi.');
      return;
    }
    const phone = getAptPhone(whatsappPreviewApt);
    if (!phone) {
      setWhatsappPreviewError('Aucun numéro de téléphone enregistré pour ce patient.');
      return;
    }

    setSendingWhatsappModal(true);
    setWhatsappPreviewError(null);
    try {
      const ok = await sendAppointmentReminder(whatsappPreviewApt, 'WhatsApp', {
        isAuto: false,
        customMessage: trimmed,
        templateMode: whatsappPreviewMode,
        templateName:
          whatsappPreviewMode === 'template' && effectiveMetaTemplateName
            ? effectiveMetaTemplateName
            : undefined,
        templateLang:
          whatsappPreviewMode === 'template' ? effectiveMetaTemplateLang : undefined,
        templateNoParams:
          whatsappPreviewMode === 'template' ? effectiveMetaTemplateNoParams : undefined,
      });

      if (!ok) {
        setWhatsappPreviewError("Impossible d'envoyer le message WhatsApp pour ce rendez-vous.");
        return;
      }

      logActivity({
        category: 'patient',
        title: isWhatsAppApiConfigured
          ? `Message WhatsApp Business API envoyé (${whatsappPreviewApt.patientName})`
          : `Message WhatsApp préparé (${whatsappPreviewApt.patientName})`,
        detail: `RDV du ${formatDateFR(whatsappPreviewApt.date)} à ${whatsappPreviewApt.startTime} · Tél ${phone}`,
        section: 'appointments',
        patientId: whatsappPreviewApt.patientId,
      });
      showToast(
        isWhatsAppApiConfigured
          ? `Message WhatsApp envoyé via API à ${whatsappPreviewApt.patientName}.`
          : `WhatsApp ouvert pour ${whatsappPreviewApt.patientName} et journalisé.`,
        'success'
      );
      setWhatsappPreviewApt(null);
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "Erreur lors de l'envoi via l'API WhatsApp.";
      setWhatsappPreviewError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setSendingWhatsappModal(false);
    }
  };

  const handleSendAppointmentReminder = async (
    apt: Appointment,
    channel: 'WhatsApp' | 'SMS' | 'Appel',
    customMessage?: string
  ) => {
    if (!permissions.canManageRecalls) return;
    const key = `${apt.id}:${channel}`;
    if (sendingReminderKey) return;
    const phone = getAptPhone(apt);
    if (!phone) {
      showToast(`Aucun numéro de téléphone enregistré pour ${apt.patientName}.`, 'error');
      return;
    }

    setSendingReminderKey(key);
    try {
      const ok = await sendAppointmentReminder(apt, channel, {
        isAuto: false,
        customMessage: customMessage?.trim() || undefined,
      });
      if (!ok) {
        showToast("Impossible d'envoyer le rappel pour ce rendez-vous.", 'error');
        return;
      }

      if (channel === 'WhatsApp') {
        logActivity({
          category: 'patient',
          title: isWhatsAppApiConfigured
            ? `Rappel WhatsApp Business API envoyé (${apt.patientName})`
            : `Rappel WhatsApp envoyé (${apt.patientName})`,
          detail: `RDV du ${formatDateFR(apt.date)} à ${apt.startTime} (${apt.actType}) · Tél ${phone}`,
          section: 'appointments',
          patientId: apt.patientId,
        });
        showToast(
          isWhatsAppApiConfigured
            ? `Rappel WhatsApp Business API envoyé à ${apt.patientName}.`
            : `WhatsApp prêt pour ${apt.patientName} et journalisé.`,
          'success'
        );
      } else if (channel === 'SMS') {
        const isSmsApiMode = Boolean(gatewayCapabilities.smsConfigured || systemHealth?.smsGateway?.configured);
        logActivity({
          category: 'patient',
          title: isSmsApiMode
            ? `Rappel SMS envoyé (${apt.patientName})`
            : `Messages (SMS) ouvert (${apt.patientName})`,
          detail: `RDV du ${formatDateFR(apt.date)} à ${apt.startTime} (${apt.actType}) · Tél ${phone}`,
          section: 'appointments',
          patientId: apt.patientId,
        });
        showToast(
          isSmsApiMode
            ? `Rappel SMS envoyé à ${apt.patientName}.`
            : `Messages (SMS) ouvert pour ${apt.patientName} et journalisé.`,
          'success'
        );
      } else {
        logActivity({
          category: 'patient',
          title: `Appel téléphonique initié (${apt.patientName})`,
          detail: `RDV du ${formatDateFR(apt.date)} à ${apt.startTime} · Tél ${phone}`,
          section: 'appointments',
          patientId: apt.patientId,
        });
        showToast(`Appel initié vers ${apt.patientName} (${phone}).`, 'info');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erreur lors de l'envoi du rappel patient.",
        'error'
      );
    } finally {
      setSendingReminderKey(null);
    }
  };

  const openInlinePatientDossier = (patientId: string, apt?: Appointment) => {
    if (apt) {
      setSelectedAptId(apt.id);
    }
    if (!canAccessSection(activeRole, 'patients')) {
      showToast('Accès au répertoire patients non autorisé.', 'error');
      return;
    }
    const pat = patientById.get(patientId);
    if (!pat) {
      showToast("Ce dossier patient n'est pas rattaché à votre profil.", 'error');
      return;
    }
    setInlineDossierPatientId(patientId);
    void logActivity({
      category: 'patient',
      title: `Dossier patient ouvert (Agenda) : ${pat.firstName} ${pat.lastName}`,
      detail: `${pat.fileNumber} · ${pat.insuranceType}`,
      section: 'appointments',
      patientId: pat.id,
    });
  };

  const conflictingModalApt = useMemo(() => {
    if (!showModal || !formState.date || !formState.startTime) return null;
    const candStart = toMinutes(formState.startTime);
    const candEnd = candStart + (Number(formState.durationMinutes) || 30);
    return (
      appointments.find((apt) => {
        if (editingApt && apt.id === editingApt.id) return false;
        if (apt.date !== formState.date) return false;
        if (apt.status === 'Annulé' || apt.status === 'Absent') return false;
        if (
          apt.practitionerId !== formState.practitionerId &&
          apt.chair !== formState.chair
        ) {
          return false;
        }
        const aptStart = toMinutes(apt.startTime);
        const aptEnd = aptStart + (apt.durationMinutes || 30);
        return aptStart < candEnd && candStart < aptEnd;
      }) || null
    );
  }, [showModal, editingApt, appointments, formState.date, formState.startTime, formState.durationMinutes, formState.practitionerId, formState.chair]);

  const openNewAppointmentModal = (
    prefillDate?: string,
    prefillTime?: string,
    prefillPractitioner?: string,
    prefillChair?: string,
    prefillPatientId?: string
  ) => {
    const effectivePrac =
      actualRole === 'collaborateur' && user
        ? practitioners.find((p) => p.uid === user.uid)
        : practitioners.find((p) => p.uid === prefillPractitioner) || practitioners[0];
    setEditingApt(null);
    setFormState({
      patientId: prefillPatientId || '',
      practitionerId:
        actualRole === 'collaborateur' && user
          ? user.uid
          : prefillPractitioner || effectivePrac?.uid || user?.uid || '',
      chair: prefillChair || effectivePrac?.chairName || chairs[0] || 'Fauteuil 1',
      date: prefillDate || selectedDate,
      startTime: prefillTime || '09:00',
      durationMinutes: actsCatalog[0]?.defaultDuration || 30,
      actType: actsCatalog[0]?.name || 'Consultation & Bilan complet',
      status: 'Confirmé',
      notes: '',
      isUrgent: false,
    });
    setModalPatientSearch('');
    setModalPatientPickerOpen(!prefillPatientId);
    setShowModal(true);
    if (!prefillPatientId && typeof window !== 'undefined') {
      window.setTimeout(() => {
        modalPatientSearchRef.current?.focus();
      }, 60);
    }
  };

  const openEditAppointmentModal = (apt: Appointment) => {
    setEditingApt(apt);
    setFormState({
      patientId: apt.patientId,
      practitionerId: apt.practitionerId,
      chair: apt.chair,
      date: apt.date,
      startTime: apt.startTime,
      durationMinutes: apt.durationMinutes,
      actType: apt.actType,
      status: apt.status,
      notes: apt.notes || '',
      isUrgent: apt.isUrgent,
    });
    setModalPatientSearch('');
    setModalPatientPickerOpen(false);
    setShowModal(true);
  };

  const handleSaveAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || savingApt) return;
    const pat = patients.find((p) => p.id === formState.patientId);
    const effectivePracId =
      actualRole === 'collaborateur' ? user.uid : formState.practitionerId || user.uid;
    const prac = practitioners.find((s) => s.uid === effectivePracId);
    const act = actsCatalog.find((a) => a.name === formState.actType);
    if (!pat && !editingApt) {
      showToast('Veuillez sélectionner un patient.', 'error');
      return;
    }

    const safeNotes = formState.notes.trim().slice(0, 500);
    const safeActType = formState.actType.slice(0, 120);
    const safeDuration = Math.max(5, Math.min(480, Number(formState.durationMinutes) || 30));

    const computedArrivedAt =
      formState.status === "Arrivé en salle d'attente" && !editingApt?.arrivedAt
        ? new Date().toISOString()
        : editingApt?.arrivedAt || '';

    setSavingApt(true);
    try {
      if (editingApt) {
        let updatePayload: Record<string, unknown>;
        if (actualRole === 'collaborateur') {
          updatePayload = {
            date: formState.date,
            startTime: formState.startTime,
            durationMinutes: safeDuration,
            actType: safeActType,
            status: formState.status,
            arrivedAt: computedArrivedAt,
            notes: safeNotes,
          };
        } else if (actualRole === 'secretaire') {
          updatePayload = {
            practitionerId: prac?.uid || effectivePracId,
            practitionerName: prac?.displayName || editingApt.practitionerName || 'Dr. Sara Bchi',
            chair: formState.chair,
            date: formState.date,
            startTime: formState.startTime,
            durationMinutes: safeDuration,
            actType: safeActType,
            categoryColor: act?.color || editingApt.categoryColor || '#0284C7',
            status: formState.status,
            arrivedAt: computedArrivedAt,
            notes: safeNotes,
            isUrgent: formState.isUrgent,
            reminderStatus: editingApt.reminderStatus || 'Non envoyé',
          };
        } else {
          updatePayload = {
            patientId: pat?.id || editingApt.patientId,
            patientName: pat ? `${pat.firstName} ${pat.lastName}` : editingApt.patientName,
            patientPhone: pat ? pat.phone : editingApt.patientPhone,
            practitionerId: prac?.uid || effectivePracId,
            practitionerName: prac?.displayName || 'Dr. Sara Bchi',
            chair: formState.chair,
            date: formState.date,
            startTime: formState.startTime,
            durationMinutes: safeDuration,
            actType: safeActType,
            categoryColor: act?.color || '#0284C7',
            status: formState.status,
            arrivedAt: computedArrivedAt,
            notes: safeNotes,
            isUrgent: formState.isUrgent,
            reminderStatus: editingApt.reminderStatus || 'Non envoyé',
          };
        }
        await saveRecord('appointments', editingApt.id, updatePayload, false);
        showToast('Rendez-vous mis à jour.', 'success');
      } else if (pat) {
        const createPayload: Record<string, unknown> = {
          patientId: pat.id,
          patientName: `${pat.firstName} ${pat.lastName}`.slice(0, 150),
          patientPhone: (pat.phone || '').slice(0, 40),
          practitionerId: prac?.uid || effectivePracId,
          practitionerName: (prac?.displayName || 'Dr. Sara Bchi').slice(0, 120),
          chair: formState.chair,
          date: formState.date,
          startTime: formState.startTime,
          durationMinutes: safeDuration,
          actType: safeActType,
          categoryColor: act?.color || '#0284C7',
          status: formState.status,
          arrivedAt: computedArrivedAt,
          notes: safeNotes,
          isUrgent: formState.isUrgent,
          reminderStatus: 'Non envoyé',
          createdBy: user.uid,
        };
        await saveRecord('appointments', generateSafeId('apt'), createPayload, true);
        showToast('Nouveau rendez-vous enregistré.', 'success');
      }
      setShowModal(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'enregistrement du rendez-vous.", 'error');
    } finally {
      setSavingApt(false);
    }
  };

  const handleStatusChange = async (apt: Appointment, nextStatus: AppointmentStatus) => {
    if (!permissions.canEditAppointments || busyAptId === apt.id) return;
    const arrivedAt =
      nextStatus === "Arrivé en salle d'attente" && !apt.arrivedAt
        ? new Date().toISOString()
        : apt.arrivedAt || '';
    setBusyAptId(apt.id);
    try {
      await saveRecord('appointments', apt.id, { status: nextStatus, arrivedAt }, false);
      showToast(`Statut mis à jour : ${nextStatus}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Impossible de mettre à jour le statut du rendez-vous.", 'error');
    } finally {
      setBusyAptId(null);
    }
  };

  const handleCreateBookingRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingBooking || !bookingForm.patientName.trim() || !bookingForm.phone.trim()) return;
    setSavingBooking(true);
    try {
      await saveRecord(
        'bookingRequests',
        generateSafeId('req'),
        {
          patientName: bookingForm.patientName.trim().slice(0, 150),
          phone: bookingForm.phone.trim().slice(0, 40),
          preferredDate: bookingForm.preferredDate,
          preferredSlot: bookingForm.preferredSlot,
          reason: (bookingForm.reason.trim() || 'Demande de consultation').slice(0, 250),
          practitionerId: practitioners[0]?.uid || user?.uid || '',
          status: 'En attente',
        },
        true
      );
      setBookingForm({
        patientName: '',
        phone: '',
        preferredDate: addDaysISO(todayISO(), 1),
        preferredSlot: 'Matin (09:00 - 13:00)',
        reason: '',
      });
      setShowBookingForm(false);
      showToast('Demande de pré-réservation enregistrée pour validation.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Impossible d'enregistrer la pré-réservation.", 'error');
    } finally {
      setSavingBooking(false);
    }
  };

  const handleValidateBookingRequest = async (reqId: string, decision: 'Validé' | 'Refusé') => {
    if (busyBookingId === reqId) return;
    setBusyBookingId(reqId);
    try {
      await saveRecord('bookingRequests', reqId, { status: decision }, false);
      showToast(
        decision === 'Validé'
          ? 'Pré-réservation validée. Créez le créneau patient dans l\'agenda.'
          : 'Pré-réservation refusée.',
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de traiter la pré-réservation.', 'error');
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleDeleteBookingRequest = async (reqId: string) => {
    if (actualRole !== 'titulaire' || busyBookingId === reqId) return;
    setBusyBookingId(reqId);
    try {
      await removeRecord('bookingRequests', reqId);
      showToast('Demande de pré-réservation supprimée.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de supprimer cette demande.', 'error');
    } finally {
      setBusyBookingId(null);
    }
  };

  const executePendingConfirm = async () => {
    if (!pendingAptConfirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (pendingAptConfirm.kind === 'status') {
        await handleStatusChange(pendingAptConfirm.apt, pendingAptConfirm.nextStatus);
      } else if (pendingAptConfirm.kind === 'delete-apt') {
        await removeRecord('appointments', pendingAptConfirm.apt.id);
        setSelectedAptId(null);
        showToast('Rendez-vous supprimé définitivement.', 'success');
      } else if (pendingAptConfirm.kind === 'booking-decision') {
        await handleValidateBookingRequest(pendingAptConfirm.reqId, pendingAptConfirm.decision);
      } else if (pendingAptConfirm.kind === 'delete-booking') {
        await handleDeleteBookingRequest(pendingAptConfirm.reqId);
      }
      setPendingAptConfirm(null);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erreur lors de l'exécution de l'action.",
        'error'
      );
    } finally {
      setConfirmBusy(false);
    }
  };

  // Mini calendar builder for selectedDate month
  const miniCalendarDays = useMemo(() => {
    const [y, m] = selectedDate.split('-').map(Number);
    const firstDay = new Date(y, m - 1, 1);
    const startWeekday = (firstDay.getDay() + 6) % 7; // Mon=0..Sun=6
    const daysInMonth = new Date(y, m, 0).getDate();
    const cells: Array<{ iso: string; day: number } | null> = [];
    for (let i = 0; i < startWeekday; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        day: d,
      });
    }
    return cells;
  }, [selectedDate]);

  // Week dates (Mon-Sat around selectedDate)
  const weekDays = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dayIdx = (dt.getDay() + 6) % 7;
    const mondayIso = addDaysISO(selectedDate, -dayIdx);
    return Array.from({ length: 6 }, (_, i) => addDaysISO(mondayIso, i));
  }, [selectedDate]);

  const columns =
    groupBy === 'practitioner'
      ? practitioners.map((p) => ({
          key: p.uid,
          title: p.displayName,
          subtitle: p.specialty || p.chairName || 'Praticien',
          color: p.color || '#0284C7',
        }))
      : chairs.map((ch) => ({
          key: ch,
          title: ch,
          subtitle: 'Planning fauteuil',
          color: '#0284C7',
        }));

  const pendingBookingsCount = bookingRequests.filter((r) => r.status === 'En attente').length;

  const workingHours = useMemo(
    () => ({
      start: clinicSettings?.workingHours?.start || '09:00',
      end: clinicSettings?.workingHours?.end || '18:00',
      lunchStart: clinicSettings?.workingHours?.lunchStart || '13:00',
      lunchEnd: clinicSettings?.workingHours?.lunchEnd || '15:00',
      saturdayStart: clinicSettings?.workingHours?.saturdayStart || '09:00',
      saturdayEnd: clinicSettings?.workingHours?.saturdayEnd || '13:00',
    }),
    [clinicSettings?.workingHours]
  );

  const selectedDayOfWeek = useMemo(
    () => new Date(`${selectedDate}T00:00:00`).getDay(),
    [selectedDate]
  );

  const timeSlots = useMemo(() => {
    const startH = Math.floor(toMinutes(workingHours.start) / 60);
    const endMinutes = toMinutes(workingHours.end);
    const lastSlotH = Math.max(startH, Math.ceil(endMinutes / 60) - 1);
    const hourSet = new Set<number>();
    for (let h = startH; h <= lastSlotH; h++) {
      hourSet.add(h);
    }
    for (const apt of dayAppointments) {
      const h = Number(apt.startTime.slice(0, 2));
      if (Number.isFinite(h)) hourSet.add(h);
    }
    const lunchStartMin = toMinutes(workingHours.lunchStart);
    const lunchEndMin = toMinutes(workingHours.lunchEnd);
    const satStartMin = toMinutes(workingHours.saturdayStart);
    const satEndMin = toMinutes(workingHours.saturdayEnd);
    const openStartMin = toMinutes(workingHours.start);

    return Array.from(hourSet)
      .sort((a, b) => a - b)
      .map((hour) => {
        const slot = formatHourSlot(hour);
        const min = hour * 60;
        let state: 'open' | 'lunch' | 'closed' = 'open';
        if (selectedDayOfWeek === 0) {
          state = 'closed';
        } else if (selectedDayOfWeek === 6) {
          if (min < satStartMin || min >= satEndMin) state = 'closed';
        } else {
          if (min < openStartMin || min >= endMinutes) {
            state = 'closed';
          } else if (min >= lunchStartMin && min < lunchEndMin) {
            state = 'lunch';
          }
        }
        return { slot, hourPrefix: String(hour).padStart(2, '0'), state };
      });
  }, [workingHours, dayAppointments, selectedDayOfWeek]);

  if (!canAccessSection(activeRole, 'appointments')) {
    return <AccessDeniedView sectionLabel="Rendez-vous" />;
  }

  return (
    <div className="space-y-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto min-w-0">
          <div className="flex items-center justify-between sm:justify-start gap-1 w-full sm:w-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1">
            <button
              type="button"
              onClick={() => setSelectedDate(addDaysISO(selectedDate, -1))}
              aria-label="Jour précédent"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 shrink-0"
              title="Jour précédent"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <input
              type="date"
              aria-label="Sélectionner la date du planning"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="min-w-0 flex-1 sm:flex-initial text-center bg-transparent px-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setSelectedDate(addDaysISO(selectedDate, 1))}
              aria-label="Jour suivant"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 shrink-0"
              title="Jour suivant"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-1 w-full sm:w-auto overflow-x-auto scrollbar-none rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
            {(
              [
                ['jour', 'Jour'],
                ['semaine', 'Semaine'],
                ['mois', 'Mois'],
                ...(permissions.canManageBookingRequests
                  ? ([['prereservations', `Pré-réservations (${pendingBookingsCount})`]] as const)
                  : []),
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewMode(id)}
                className={`rounded-md px-3 py-1.5 min-h-[36px] sm:min-h-0 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === id
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-between sm:justify-end">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs">
            <button
              type="button"
              onClick={() => setGroupBy('practitioner')}
              className={`rounded-md px-2.5 py-1.5 sm:py-1 font-medium whitespace-nowrap ${
                groupBy === 'practitioner' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Par Praticien
            </button>
            <button
              type="button"
              onClick={() => setGroupBy('chair')}
              className={`rounded-md px-2.5 py-1.5 sm:py-1 font-medium whitespace-nowrap ${
                groupBy === 'chair' ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Par Fauteuil
            </button>
          </div>

          {permissions.canEditAppointments && (
            <button
              type="button"
              onClick={() => openNewAppointmentModal()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium text-white hover:bg-sky-700 transition-colors whitespace-nowrap w-full sm:w-auto"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Nouveau Rendez-vous</span>
            </button>
          )}
        </div>
      </div>

      {/* Filters Row */}
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
        <select
          value={filterPractitioner}
          onChange={(e) => setFilterPractitioner(e.target.value)}
          className="w-full sm:w-auto min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 focus:border-sky-500 focus:outline-none"
        >
          <option value="all">Tous les praticiens</option>
          {practitioners.map((p) => (
            <option key={p.uid} value={p.uid}>
              {p.displayName}
            </option>
          ))}
        </select>

        <select
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          className="w-full sm:w-auto min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 focus:border-sky-500 focus:outline-none"
        >
          <option value="all">Tous les statuts</option>
          {STATUS_OPTIONS.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>

        <div className="relative w-full sm:flex-1 sm:min-w-[240px] sm:max-w-md">
          <Search className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onFocus={() => setSearchDropdownOpen(true)}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchDropdownOpen(true);
            }}
            placeholder="Rechercher un nom de patient, N° dossier, téléphone..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-8 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchDropdownOpen(false);
              }}
              aria-label="Effacer la recherche"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}

          {searchDropdownOpen && searchQuery.trim() && (
            <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden max-h-[380px] overflow-y-auto">
              <div className="flex items-center justify-between px-3 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-100 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span>
                  Résultats rapides ({quickSearchMatches.appointments.length} RDV · {quickSearchMatches.patients.length} patients)
                </span>
                <button
                  type="button"
                  onClick={() => setSearchDropdownOpen(false)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  Fermer
                </button>
              </div>

              {quickSearchMatches.appointments.length === 0 && quickSearchMatches.patients.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  Aucun patient ni rendez-vous trouvé pour « {searchQuery} ».
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {quickSearchMatches.appointments.length > 0 && (
                    <div className="p-2 space-y-1">
                      <p className="px-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        Rendez-vous correspondants (cliquer pour ouvrir)
                      </p>
                      {quickSearchMatches.appointments.map((apt) => (
                        <button
                          key={apt.id}
                          type="button"
                          onClick={() => {
                            setSelectedDate(apt.date);
                            setViewMode('jour');
                            setSearchDropdownOpen(false);
                            openInlinePatientDossier(apt.patientId, apt);
                          }}
                          className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-sky-50 dark:hover:bg-sky-950/40 transition-colors"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {getAptPatientName(apt)}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {apt.actType} · {apt.practitionerName}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-mono text-[11px] font-semibold text-sky-700 dark:text-sky-400 tabular-nums">
                              {formatDateFR(apt.date)} · {apt.startTime}
                            </p>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              {apt.status}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {quickSearchMatches.patients.length > 0 && (
                    <div className="p-2 space-y-1">
                      <p className="px-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        Fiches patients ({quickSearchMatches.patients.length})
                      </p>
                      {quickSearchMatches.patients.map((pat) => (
                        <div
                          key={pat.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {pat.firstName} {pat.lastName}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                              {pat.fileNumber} {pat.phone ? `· ${pat.phone}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {permissions.canEditAppointments && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSearchDropdownOpen(false);
                                  openNewAppointmentModal(selectedDate, '09:00', undefined, undefined, pat.id);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-700"
                              >
                                <Plus className="h-3 w-3" />
                                <span>Planifier</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setSearchDropdownOpen(false);
                                openInlinePatientDossier(pat.id);
                              }}
                              className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                            >
                              Dossier
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
            <span>
              Lun–Ven : <strong className="font-mono text-slate-700 dark:text-slate-200">{workingHours.start}–{workingHours.lunchStart}</strong> / <strong className="font-mono text-slate-700 dark:text-slate-200">{workingHours.lunchEnd}–{workingHours.end}</strong> · Sam : <strong className="font-mono text-slate-700 dark:text-slate-200">{workingHours.saturdayStart}–{workingHours.saturdayEnd}</strong>
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono">
            <Phone className="h-3 w-3 text-sky-600 dark:text-sky-400" />
            <span>{clinicSettings?.phone || '+212603710593'}</span>
          </span>
        </div>
      </div>

      {/* Main Content + Right Side Inspector */}
      {viewMode === 'prereservations' && permissions.canManageBookingRequests ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Demandes de Pré-réservation en ligne
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Souhaits de rendez-vous soumis par les patients en attente de validation manuelle par l'accueil.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBookingForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Simuler / Saisir une demande en ligne</span>
            </button>
          </div>

          {showBookingForm && (
            <form
              onSubmit={handleCreateBookingRequest}
              className="grid grid-cols-1 md:grid-cols-6 gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4"
            >
              <input
                required
                placeholder="Nom complet du patient"
                value={bookingForm.patientName}
                onChange={(e) => setBookingForm({ ...bookingForm, patientName: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
              <input
                required
                placeholder="Téléphone (+212...)"
                value={bookingForm.phone}
                onChange={(e) => setBookingForm({ ...bookingForm, phone: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
              <input
                type="date"
                value={bookingForm.preferredDate}
                onChange={(e) => setBookingForm({ ...bookingForm, preferredDate: e.target.value })}
                className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
              <select
                value={bookingForm.preferredSlot}
                onChange={(e) => setBookingForm({ ...bookingForm, preferredSlot: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="Matin (09:00 - 13:00)">Matin (09:00 - 13:00)</option>
                <option value="Après-midi (15:00 - 18:00)">Après-midi (15:00 - 18:00)</option>
                <option value="Samedi matin (09:00 - 13:00)">Samedi matin (09:00 - 13:00)</option>
              </select>
              <input
                placeholder="Motif du rendez-vous"
                value={bookingForm.reason}
                onChange={(e) => setBookingForm({ ...bookingForm, reason: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={savingBooking}
                className="rounded-lg bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
              >
                {savingBooking ? 'Envoi...' : 'Soumettre la demande'}
              </button>
            </form>
          )}

          {/* Mobile Pre-reservations Card List */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {bookingRequests.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Aucune demande de pré-réservation pour le moment.
              </p>
            ) : (
              bookingRequests.map((req) => (
                <div key={req.id} className="py-3.5 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {req.patientName}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {req.phone}
                      </p>
                    </div>
                    <span
                      className={`text-[11px] font-semibold shrink-0 ${
                        req.status === 'Validé'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : req.status === 'Refusé'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    <span className="font-mono tabular-nums">{formatDateFR(req.preferredDate)}</span> · {req.preferredSlot || 'Flexible'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{req.reason}</p>
                  {(permissions.canEditAppointments || actualRole === 'titulaire') && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {req.status === 'En attente' && permissions.canEditAppointments && (
                        <>
                          <button
                            type="button"
                            disabled={busyBookingId === req.id}
                            onClick={() =>
                              setPendingAptConfirm({
                                kind: 'booking-decision',
                                reqId: req.id,
                                patientName: req.patientName,
                                decision: 'Validé',
                              })
                            }
                            className="flex-1 min-h-[40px] rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            Confirmer / Valider
                          </button>
                          <button
                            type="button"
                            disabled={busyBookingId === req.id}
                            onClick={() =>
                              setPendingAptConfirm({
                                kind: 'booking-decision',
                                reqId: req.id,
                                patientName: req.patientName,
                                decision: 'Refusé',
                              })
                            }
                            className="flex-1 min-h-[40px] rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
                          >
                            Refuser
                          </button>
                        </>
                      )}
                      {actualRole === 'titulaire' && (
                        <button
                          type="button"
                          disabled={busyBookingId === req.id}
                          onClick={() =>
                            setPendingAptConfirm({
                              kind: 'delete-booking',
                              reqId: req.id,
                              patientName: req.patientName,
                            })
                          }
                          className="min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg border border-red-200 dark:border-red-800 px-3 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-60"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Supprimer</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 font-medium">Patient</th>
                  <th className="py-2.5 font-medium">Téléphone</th>
                  <th className="py-2.5 font-medium">Date souhaitée</th>
                  <th className="py-2.5 font-medium">Motif</th>
                  <th className="py-2.5 font-medium">Statut</th>
                  <th className="py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {bookingRequests.map((req) => (
                  <tr key={req.id}>
                    <td className="py-3 font-semibold text-slate-900 dark:text-slate-100">{req.patientName}</td>
                    <td className="py-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">{req.phone}</td>
                    <td className="py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatDateFR(req.preferredDate)} · {req.preferredSlot || 'Flexible'}
                    </td>
                    <td className="py-3 text-slate-600 dark:text-slate-300">{req.reason}</td>
                    <td className="py-3 font-medium">
                      <span
                        className={
                          req.status === 'Validé'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : req.status === 'Refusé'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {req.status}
                      </span>
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                      {req.status === 'En attente' && permissions.canEditAppointments && (
                        <>
                          <button
                            type="button"
                            disabled={busyBookingId === req.id}
                            onClick={() =>
                              setPendingAptConfirm({
                                kind: 'booking-decision',
                                reqId: req.id,
                                patientName: req.patientName,
                                decision: 'Validé',
                              })
                            }
                            className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                          >
                            Confirmer / Valider
                          </button>
                          <button
                            type="button"
                            disabled={busyBookingId === req.id}
                            onClick={() =>
                              setPendingAptConfirm({
                                kind: 'booking-decision',
                                reqId: req.id,
                                patientName: req.patientName,
                                decision: 'Refusé',
                              })
                            }
                            className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                          >
                            Refuser
                          </button>
                        </>
                      )}
                      {actualRole === 'titulaire' && (
                        <button
                          type="button"
                          disabled={busyBookingId === req.id}
                          onClick={() =>
                            setPendingAptConfirm({
                              kind: 'delete-booking',
                              reqId: req.id,
                              patientName: req.patientName,
                            })
                          }
                          title="Supprimer cette pré-réservation"
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-60 whitespace-nowrap"
                        >
                          <Trash2 className="h-3 w-3 shrink-0" />
                          <span>Supprimer</span>
                        </button>
                      )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left Schedule Matrix */}
          <div className="xl:col-span-9 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {viewMode === 'jour' && (
              <>
                {/* Mobile Native-Style Day Agenda List (< md) */}
                <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {formatDateFR(selectedDate)}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {dayAppointments.length} rendez-vous prévu{dayAppointments.length > 1 ? 's' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {permissions.canEditAppointments && (
                        <button
                          type="button"
                          onClick={() => openNewAppointmentModal(selectedDate)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-sky-700 whitespace-nowrap"
                        >
                          <Plus className="h-3 w-3" />
                          <span>+ RDV</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowMobileGrid((v) => !v)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
                      >
                        {showMobileGrid ? 'Liste compacte' : 'Grille horaire'}
                      </button>
                    </div>
                  </div>

                  {!showMobileGrid && (
                    dayAppointments.length === 0 ? (
                      <div className="p-6 text-center space-y-3">
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Aucun rendez-vous pour le {formatDateFR(selectedDate)}.
                        </p>
                        {permissions.canEditAppointments && (
                          <button
                            type="button"
                            onClick={() => openNewAppointmentModal(selectedDate)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 min-h-[42px] text-xs font-medium text-white hover:bg-sky-700"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Planifier un rendez-vous</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="p-3 space-y-2.5">
                        {dayAppointments.map((apt) => {
                          const phone = getAptPhone(apt);
                          const waitMin =
                            apt.status === "Arrivé en salle d'attente"
                              ? computeWaitingMinutes(apt.arrivedAt)
                              : 0;
                          const isBusyAny = sendingReminderKey?.startsWith(`${apt.id}:`);
                          return (
                            <div
                              key={apt.id}
                              onClick={() => openInlinePatientDossier(apt.patientId, apt)}
                              className={`rounded-xl border p-3 space-y-2.5 transition-all cursor-pointer ${
                                selectedApt?.id === apt.id ? 'ring-2 ring-sky-500' : ''
                              } ${STATUS_STYLE[apt.status]}`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-xs font-bold tabular-nums shrink-0">
                                      {apt.startTime}
                                    </span>
                                    <span className="text-xs font-bold truncate">
                                      {apt.patientName}
                                    </span>
                                  </div>
                                  <p className="text-[11px] opacity-90 mt-0.5 truncate">
                                    {apt.actType} · {apt.durationMinutes} min · {apt.chair}
                                  </p>
                                  <p className="text-[11px] opacity-80 truncate">
                                    {apt.practitionerName}
                                    {phone ? ` · ${phone}` : ''}
                                  </p>
                                </div>
                                <div className="text-right shrink-0 space-y-1">
                                  <span className="inline-block rounded-md bg-white/70 dark:bg-slate-900/50 px-2 py-0.5 text-[10px] font-semibold">
                                    {apt.status}
                                  </span>
                                  {apt.reminderStatus && apt.reminderStatus !== 'Non envoyé' && (
                                    <p className="text-[10px] font-medium opacity-90">
                                      {apt.reminderStatus}
                                    </p>
                                  )}
                                </div>
                              </div>

                              {waitMin > 0 && (
                                <p className="text-[11px] font-mono font-semibold tabular-nums">
                                  Salle d&apos;attente : {waitMin} min
                                </p>
                              )}

                              {permissions.canManageRecalls && (
                                <div
                                  className="space-y-1.5 pt-1.5 border-t border-black/10 dark:border-white/10"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    disabled={!phone || isBusyAny}
                                    onClick={() => openWhatsAppPreviewModal(apt)}
                                    className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                                    <span>Envoyer message WhatsApp</span>
                                  </button>
                                  <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                      type="button"
                                      disabled={!phone || isBusyAny}
                                      onClick={() => void handleSendAppointmentReminder(apt, 'SMS')}
                                      className="min-h-[36px] inline-flex items-center justify-center gap-1 rounded-lg bg-sky-600 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-45"
                                    >
                                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                                      <span>
                                        {sendingReminderKey === `${apt.id}:SMS` ? '...' : 'SMS'}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={!phone || isBusyAny}
                                      onClick={() => void handleSendAppointmentReminder(apt, 'Appel')}
                                      className="min-h-[36px] inline-flex items-center justify-center gap-1 rounded-lg bg-slate-800 dark:bg-slate-700 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-900 disabled:opacity-45"
                                    >
                                      <PhoneCall className="h-3.5 w-3.5 shrink-0" />
                                      <span>Appeler</span>
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )
                  )}
                </div>

                {/* Desktop / Optional Schedule Matrix */}
                <div className={`${showMobileGrid ? 'block' : 'hidden md:block'} overflow-x-auto`}>
                  <div className="min-w-[700px]">
                    {/* Column headers */}
                    <div
                      className="grid border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60"
                      style={{ gridTemplateColumns: `80px repeat(${Math.max(1, columns.length)}, minmax(180px, 1fr))` }}
                    >
                      <div className="p-3 text-xs font-medium text-slate-500 dark:text-slate-400">Heure</div>
                      {columns.map((col) => (
                        <div key={col.key} className="border-l border-slate-200 dark:border-slate-800 p-3">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{col.title}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">{col.subtitle}</p>
                        </div>
                      ))}
                    </div>

                    {/* Day status notice when Saturday or Sunday */}
                    {(selectedDayOfWeek === 0 || selectedDayOfWeek === 6) && (
                      <div className="border-b border-slate-200 dark:border-slate-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                        {selectedDayOfWeek === 0
                          ? 'Dimanche — Cabinet fermé selon les horaires habituels (créneaux disponibles sur urgence).'
                          : `Samedi — Consultations le matin uniquement (${workingHours.saturdayStart} – ${workingHours.saturdayEnd}).`}
                      </div>
                    )}

                    {/* Time slot rows */}
                    {timeSlots.map(({ slot, hourPrefix, state }) => {
                      const isBreakOrClosed = state !== 'open';
                      return (
                        <div
                          key={slot}
                          className={`grid border-b border-slate-100 dark:border-slate-800 min-h-[68px] ${
                            isBreakOrClosed ? 'bg-slate-50/70 dark:bg-slate-800/25' : ''
                          }`}
                          style={{
                            gridTemplateColumns: `80px repeat(${Math.max(1, columns.length)}, minmax(180px, 1fr))`,
                          }}
                        >
                          <div
                            role={permissions.canEditAppointments ? 'button' : undefined}
                            tabIndex={permissions.canEditAppointments ? 0 : undefined}
                            onClick={() => {
                              if (permissions.canEditAppointments) {
                                openNewAppointmentModal(selectedDate, slot);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (permissions.canEditAppointments && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault();
                                openNewAppointmentModal(selectedDate, slot);
                              }
                            }}
                            title={permissions.canEditAppointments ? `Planifier un rendez-vous à ${slot}` : undefined}
                            className={`p-3 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums ${
                              permissions.canEditAppointments
                                ? 'cursor-pointer hover:bg-sky-50/70 dark:hover:bg-sky-950/30 hover:text-sky-700 dark:hover:text-sky-300 transition-colors'
                                : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span>{slot}</span>
                              {permissions.canEditAppointments && (
                                <Plus className="h-3 w-3 opacity-60" />
                              )}
                            </div>
                            {state === 'lunch' && (
                              <div className="mt-0.5 font-sans text-[10px] font-medium text-slate-400 dark:text-slate-500">
                                Pause
                              </div>
                            )}
                            {state === 'closed' && (
                              <div className="mt-0.5 font-sans text-[10px] font-medium text-slate-400 dark:text-slate-500">
                                Fermé
                              </div>
                            )}
                          </div>
                          {columns.map((col) => {
                            const cellApts = dayAppointments.filter((apt) => {
                              const matchCol =
                                groupBy === 'practitioner'
                                  ? apt.practitionerId === col.key
                                  : apt.chair === col.key;
                              return matchCol && apt.startTime.slice(0, 2) === hourPrefix;
                            });
                            return (
                              <div
                                key={col.key}
                                onClick={() => {
                                  if (permissions.canEditAppointments) {
                                    openNewAppointmentModal(
                                      selectedDate,
                                      slot,
                                      groupBy === 'practitioner' ? col.key : undefined,
                                      groupBy === 'chair' ? col.key : undefined
                                    );
                                  }
                                }}
                                title={
                                  permissions.canEditAppointments
                                    ? `Ajouter un rendez-vous à ${slot} (${col.title})`
                                    : undefined
                                }
                                className="group relative border-l border-slate-100 dark:border-slate-800 p-1.5 space-y-1.5 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                              >
                                {permissions.canEditAppointments && cellApts.length === 0 && (
                                  <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1 text-[10px] font-medium text-sky-600 dark:text-sky-400 px-1 py-0.5">
                                    <Plus className="h-3 w-3" />
                                    <span>RDV {slot}</span>
                                  </div>
                                )}
                                {cellApts.map((apt) => {
                                  const waitMin =
                                    apt.status === "Arrivé en salle d'attente"
                                      ? computeWaitingMinutes(apt.arrivedAt)
                                      : 0;
                                  const phone = getAptPhone(apt);
                                  const isBusyAny = sendingReminderKey?.startsWith(`${apt.id}:`);
                                  return (
                                    <div
                                      key={apt.id}
                                      role="button"
                                      tabIndex={0}
                                      title={`Cliquer pour ouvrir directement le dossier de ${apt.patientName}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openInlinePatientDossier(apt.patientId, apt);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          openInlinePatientDossier(apt.patientId, apt);
                                        }
                                      }}
                                      className={`w-full rounded-lg border p-2 text-left transition-all cursor-pointer hover:shadow-xs ${
                                        selectedApt?.id === apt.id ? 'ring-2 ring-sky-500' : ''
                                      } ${STATUS_STYLE[apt.status]}`}
                                    >
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="text-xs font-semibold truncate">{getAptPatientName(apt)}</span>
                                        <span className="font-mono text-[10px] tabular-nums shrink-0">
                                          {apt.startTime}
                                        </span>
                                      </div>
                                      <p className="text-[11px] opacity-85 truncate mt-0.5">
                                        {apt.actType} · {apt.durationMinutes} min
                                      </p>
                                      {waitMin > 0 && (
                                        <p className="text-[10px] font-mono font-semibold mt-0.5 tabular-nums">
                                          Salle d&apos;attente : {waitMin} min
                                        </p>
                                      )}
                                      {permissions.canManageRecalls && (
                                        <div
                                          className="mt-1.5 pt-1.5 border-t border-black/10 dark:border-white/10 space-y-1"
                                          onClick={(e) => e.stopPropagation()}
                                        >
                                          <div className="flex flex-wrap items-center gap-1">
                                            <button
                                              type="button"
                                              disabled={!phone || isBusyAny}
                                              title={
                                                phone
                                                  ? `Prévisualiser et envoyer un message WhatsApp à ${apt.patientName}`
                                                  : 'Téléphone manquant'
                                              }
                                              onClick={() => openWhatsAppPreviewModal(apt)}
                                              className="inline-flex items-center gap-1 rounded bg-emerald-600/95 hover:bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40 whitespace-nowrap"
                                            >
                                              <MessageCircle className="h-3 w-3 shrink-0" />
                                              <span>WhatsApp</span>
                                            </button>
                                            <button
                                              type="button"
                                              disabled={!phone || isBusyAny}
                                              title={
                                                phone ? `Rappel SMS à ${apt.patientName}` : 'Téléphone manquant'
                                              }
                                              onClick={() => void handleSendAppointmentReminder(apt, 'SMS')}
                                              className="inline-flex items-center gap-1 rounded bg-sky-600/90 hover:bg-sky-700 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40 whitespace-nowrap"
                                            >
                                              <MessageSquare className="h-3 w-3 shrink-0" />
                                              <span>SMS</span>
                                            </button>
                                            <button
                                              type="button"
                                              disabled={!phone || isBusyAny}
                                              aria-label={phone ? `Appeler ${apt.patientName}` : 'Appeler le patient'}
                                              title={phone ? `Appeler ${apt.patientName}` : 'Téléphone manquant'}
                                              onClick={() => void handleSendAppointmentReminder(apt, 'Appel')}
                                              className="inline-flex items-center justify-center rounded bg-slate-800/90 hover:bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40"
                                            >
                                              <PhoneCall className="h-3 w-3 shrink-0" />
                                            </button>
                                          </div>
                                          {apt.reminderStatus && apt.reminderStatus !== 'Non envoyé' && (
                                            <p className="text-[10px] font-medium opacity-85 truncate">
                                              {apt.reminderStatus}
                                            </p>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {viewMode === 'semaine' && (
              <div className="grid grid-cols-1 md:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
                {weekDays.map((dayIso) => {
                  const list = filteredAppointments
                    .filter((a) => a.date === dayIso)
                    .sort((a, b) => a.startTime.localeCompare(b.startTime));
                  return (
                    <div key={dayIso} className="p-3 space-y-2 md:min-h-[340px]">
                      <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDate(dayIso);
                            setViewMode('jour');
                          }}
                          className={`flex-1 text-left ${
                            dayIso === selectedDate ? 'text-sky-700 dark:text-sky-400 font-bold' : 'text-slate-800 dark:text-slate-200 font-semibold'
                          }`}
                        >
                          <p className="text-xs">{formatDateFR(dayIso)}</p>
                          <p className="text-[11px] font-normal text-slate-500 dark:text-slate-400">{list.length} RDV</p>
                        </button>
                        {permissions.canEditAppointments && (
                          <button
                            type="button"
                            onClick={() => openNewAppointmentModal(dayIso, '09:00')}
                            title={`Ajouter un rendez-vous le ${formatDateFR(dayIso)}`}
                            className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-1 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {list.map((apt) => {
                          const phone = getAptPhone(apt);
                          const isBusyAny = sendingReminderKey?.startsWith(`${apt.id}:`);
                          return (
                            <div
                              key={apt.id}
                              role="button"
                              tabIndex={0}
                              title={`Cliquer pour ouvrir directement le dossier de ${apt.patientName}`}
                              onClick={() => openInlinePatientDossier(apt.patientId, apt)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  openInlinePatientDossier(apt.patientId, apt);
                                }
                              }}
                              className={`w-full rounded-lg border p-2 text-left text-[11px] cursor-pointer hover:shadow-xs ${
                                selectedApt?.id === apt.id ? 'ring-2 ring-sky-500' : ''
                              } ${STATUS_STYLE[apt.status]}`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <p className="font-mono font-semibold tabular-nums">{apt.startTime}</p>
                                {apt.reminderStatus && apt.reminderStatus !== 'Non envoyé' && (
                                  <span className="text-[9px] font-semibold opacity-80 truncate">
                                    {apt.reminderStatus}
                                  </span>
                                )}
                              </div>
                              <p className="font-semibold truncate">{getAptPatientName(apt)}</p>
                              <p className="truncate opacity-80">{apt.actType}</p>
                              {permissions.canManageRecalls && (
                                <div
                                  className="mt-1.5 pt-1 border-t border-black/10 dark:border-white/10 flex flex-wrap items-center gap-1"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    disabled={!phone || isBusyAny}
                                    title="Prévisualiser et envoyer un message WhatsApp"
                                    onClick={() => openWhatsAppPreviewModal(apt)}
                                    className="inline-flex items-center gap-1 rounded bg-emerald-600/95 hover:bg-emerald-700 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40 whitespace-nowrap"
                                  >
                                    <MessageCircle className="h-2.5 w-2.5 shrink-0" />
                                    <span>WhatsApp</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!phone || isBusyAny}
                                    title="SMS"
                                    onClick={() => void handleSendAppointmentReminder(apt, 'SMS')}
                                    className="rounded bg-sky-600/90 hover:bg-sky-700 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40 whitespace-nowrap"
                                  >
                                    SMS
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!phone || isBusyAny}
                                    aria-label={phone ? `Appeler ${apt.patientName}` : 'Appeler le patient'}
                                    title="Appeler"
                                    onClick={() => void handleSendAppointmentReminder(apt, 'Appel')}
                                    className="inline-flex items-center justify-center rounded bg-slate-800/90 hover:bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-40"
                                  >
                                    <PhoneCall className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {viewMode === 'mois' && (
              <div className="p-2.5 sm:p-4">
                <div className="grid grid-cols-7 gap-1 sm:gap-2 text-center text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                  <span>Lun</span>
                  <span>Mar</span>
                  <span>Mer</span>
                  <span>Jeu</span>
                  <span>Ven</span>
                  <span>Sam</span>
                  <span>Dim</span>
                </div>
                <div className="grid grid-cols-7 gap-1 sm:gap-2">
                  {miniCalendarDays.map((cell, idx) => {
                    if (!cell) return <div key={`e-${idx}`} className="h-14 sm:h-24 rounded-lg bg-slate-50/50 dark:bg-slate-800/30" />;
                    const count = filteredAppointments.filter((a) => a.date === cell.iso).length;
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        onClick={() => {
                          setSelectedDate(cell.iso);
                          setViewMode('jour');
                        }}
                        className={`h-14 sm:h-24 rounded-lg border p-1 sm:p-2 text-left flex flex-col justify-between transition-colors ${
                          cell.iso === selectedDate
                            ? 'border-sky-600 dark:border-sky-400 bg-sky-50/60 dark:bg-sky-950/60'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="font-mono text-[11px] sm:text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {cell.day}
                        </span>
                        {count > 0 && (
                          <span className="text-[10px] sm:text-[11px] font-medium text-sky-700 dark:text-sky-400 tabular-nums truncate">
                            {count}<span className="hidden sm:inline"> RDV</span>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right Mini Calendar + Appointment Details Panel */}
          <div className="xl:col-span-3 min-w-0 space-y-4">
            {/* Mini Calendar */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedDate(shiftMonthISO(selectedDate, -1))}
                    className="rounded p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Mois précédent"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 capitalize">
                    {new Date(selectedDate + 'T00:00:00').toLocaleDateString('fr-FR', {
                      month: 'long',
                      year: 'numeric',
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedDate(shiftMonthISO(selectedDate, 1))}
                    className="rounded p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Mois suivant"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedDate(todayISO())}
                  className="text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline"
                >
                  Aujourd'hui
                </button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-slate-400 dark:text-slate-500 mb-1">
                <span>L</span>
                <span>M</span>
                <span>M</span>
                <span>J</span>
                <span>V</span>
                <span>S</span>
                <span>D</span>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-xs tabular-nums">
                {miniCalendarDays.map((cell, idx) =>
                  cell ? (
                    <button
                      key={cell.iso}
                      type="button"
                      onClick={() => setSelectedDate(cell.iso)}
                      className={`h-7 w-7 mx-auto rounded-full flex items-center justify-center font-mono text-[11px] transition-colors ${
                        cell.iso === selectedDate
                          ? 'bg-sky-600 text-white font-bold'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {cell.day}
                    </button>
                  ) : (
                    <span key={`blank-${idx}`} />
                  )
                )}
              </div>
            </div>

            {/* Appointment Details Panel */}
            <div
              id="appointment-details-panel"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4 scroll-mt-20"
            >
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Détails du rendez-vous</h3>
                {selectedApt && (
                  <span className="text-[11px] font-medium text-sky-700 dark:text-sky-400">{selectedApt.status}</span>
                )}
              </div>

              {selectedApt ? (
                <>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Patient</span>
                      <button
                        type="button"
                        onClick={() => openInlinePatientDossier(selectedApt.patientId, selectedApt)}
                        className="font-semibold text-sky-700 dark:text-sky-400 hover:underline text-right"
                      >
                        {selectedApt.patientName}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => openInlinePatientDossier(selectedApt.patientId, selectedApt)}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/80 dark:bg-sky-950/50 px-3 py-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span>Voir le dossier 360° ici</span>
                    </button>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Téléphone</span>
                      <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                        {getAptPhone(selectedApt) || '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Acte</span>
                      <span className="text-slate-900 dark:text-slate-100 text-right">{selectedApt.actType}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Praticien / Fauteuil</span>
                      <span className="text-slate-900 dark:text-slate-100 text-right">
                        {selectedApt.practitionerName} · {selectedApt.chair}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Date & Heure</span>
                      <span className="font-mono text-slate-900 dark:text-slate-100 tabular-nums text-right">
                        {formatDateFR(selectedApt.date)} · {selectedApt.startTime} ({selectedApt.durationMinutes} min)
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Statut rappel</span>
                      <span
                        className={`font-medium text-right ${
                          selectedApt.reminderStatus && selectedApt.reminderStatus !== 'Non envoyé'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {selectedApt.reminderStatus || 'Non envoyé'}
                      </span>
                    </div>
                    {selectedApt.status === "Arrivé en salle d'attente" && (
                      <div className="flex justify-between gap-2 text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 rounded-lg px-2.5 py-1.5">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" /> Temps d'attente
                        </span>
                        <span className="font-mono font-bold tabular-nums">
                          {computeWaitingMinutes(selectedApt.arrivedAt)} min
                        </span>
                      </div>
                    )}
                    {selectedApt.notes && (
                      <div className="pt-1">
                        <p className="text-slate-500 dark:text-slate-400 mb-0.5">Notes cliniques</p>
                        <p className="text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 rounded-lg p-2">{selectedApt.notes}</p>
                      </div>
                    )}
                  </div>

                  {/* Rappels Patient : API WhatsApp Business, SMS & Appel */}
                  {permissions.canManageRecalls && (
                    <div className="space-y-2.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                          Rappels patient (WhatsApp · SMS · Appel)
                        </p>
                        <span
                          className={`text-[10px] font-medium ${
                            systemHealth?.whatsappGateway?.configured
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {systemHealth?.whatsappGateway?.configured
                            ? 'API WhatsApp active'
                            : 'WhatsApp direct / API'}
                        </span>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="apt-reminder-draft"
                            className="text-[11px] text-slate-500 dark:text-slate-400"
                          >
                            Message personnalisé
                          </label>
                          {reminderDraft !== defaultSelectedAptMessage && (
                            <button
                              type="button"
                              onClick={() => setReminderDraft(defaultSelectedAptMessage)}
                              className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-700 dark:text-sky-400 hover:underline"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              <span>Réinitialiser</span>
                            </button>
                          )}
                        </div>
                        <textarea
                          id="apt-reminder-draft"
                          rows={3}
                          maxLength={500}
                          value={reminderDraft}
                          onChange={(e) => setReminderDraft(e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 leading-relaxed focus:bg-white dark:focus:bg-slate-800 focus:border-sky-500 focus:outline-none"
                        />
                      </div>

                      {!getAptPhone(selectedApt) ? (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 rounded-lg px-2.5 py-1.5">
                          Renseignez un numéro de téléphone dans la fiche patient pour activer l&apos;envoi.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          <button
                            type="button"
                            disabled={Boolean(sendingReminderKey)}
                            onClick={() => openWhatsAppPreviewModal(selectedApt, reminderDraft)}
                            className="w-full min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-60"
                          >
                            <MessageCircle className="h-4 w-4 shrink-0" />
                            <span>Envoyer message WhatsApp</span>
                          </button>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={Boolean(sendingReminderKey)}
                              onClick={() =>
                                void handleSendAppointmentReminder(selectedApt, 'SMS', reminderDraft)
                              }
                              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-2.5 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-60"
                            >
                              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {sendingReminderKey === `${selectedApt.id}:SMS` ? 'Envoi...' : 'SMS'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(sendingReminderKey)}
                              onClick={() => void handleSendAppointmentReminder(selectedApt, 'Appel')}
                              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-2.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors disabled:opacity-60"
                            >
                              <PhoneCall className="h-3.5 w-3.5 shrink-0" />
                              <span>Appeler</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {permissions.canEditAppointments && (
                    <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Cycle de vie du rendez-vous</p>
                      {selectedApt.status === 'En attente' && (
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => handleStatusChange(selectedApt, 'Confirmé')}
                          className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors disabled:opacity-60"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Confirmer ce rendez-vous</span>
                        </button>
                      )}
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => handleStatusChange(selectedApt, "Arrivé en salle d'attente")}
                          className="flex items-center justify-center gap-1 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-2 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-60"
                        >
                          <UserCheck className="h-3 w-3" />
                          <span>Arrivé</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => handleStatusChange(selectedApt, 'Au fauteuil')}
                          className="flex items-center justify-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-1.5 text-[11px] font-medium text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Au fauteuil</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => handleStatusChange(selectedApt, 'Terminé')}
                          className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                        >
                          Terminé
                        </button>
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() =>
                            setPendingAptConfirm({
                              kind: 'status',
                              apt: selectedApt,
                              nextStatus: 'Absent',
                            })
                          }
                          className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-2 py-1.5 text-[11px] font-medium text-red-800 dark:text-red-200 hover:bg-red-100 dark:hover:bg-red-900/60 disabled:opacity-60"
                        >
                          Absent
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => openEditAppointmentModal(selectedApt)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-1.5 px-2.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                        >
                          <Pencil className="h-3 w-3 shrink-0" />
                          <span>Modifier / Reporter</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() =>
                            setPendingAptConfirm({
                              kind: 'status',
                              apt: selectedApt,
                              nextStatus: 'Annulé',
                            })
                          }
                          className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                        >
                          Annuler RDV
                        </button>
                        {actualRole === 'titulaire' && (
                          <button
                            type="button"
                            disabled={busyAptId === selectedApt.id}
                            onClick={() =>
                              setPendingAptConfirm({
                                kind: 'delete-apt',
                                apt: selectedApt,
                              })
                            }
                            title="Supprimer le rendez-vous"
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-800 px-2.5 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-60 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5 shrink-0" />
                            <span>Supprimer</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Sélectionnez un rendez-vous dans le planning pour afficher ses détails.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* New / Edit Appointment Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-black/70 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingApt ? 'Modifier le rendez-vous' : 'Nouveau rendez-vous'}
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setShowModal(false)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAppointment} className="mt-4 space-y-3 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block font-medium text-slate-700 dark:text-slate-200">
                    Patient (Recherche rapide par nom, dossier ou téléphone)
                  </label>
                  {selectedModalPatient &&
                    !(Boolean(editingApt) && (actualRole === 'collaborateur' || actualRole === 'secretaire')) && (
                      <button
                        type="button"
                        onClick={() => {
                          setModalPatientPickerOpen(true);
                          setModalPatientSearch('');
                          window.setTimeout(() => modalPatientSearchRef.current?.focus(), 40);
                        }}
                        className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                      >
                        Changer de patient
                      </button>
                    )}
                </div>

                {selectedModalPatient && !modalPatientPickerOpen ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {selectedModalPatient.firstName} {selectedModalPatient.lastName}
                      </p>
                      <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate tabular-nums">
                        {selectedModalPatient.fileNumber}
                        {selectedModalPatient.phone ? ` · ${selectedModalPatient.phone}` : ''}
                        {selectedModalPatient.insuranceType ? ` · ${selectedModalPatient.insuranceType}` : ''}
                      </p>
                    </div>
                    {!(Boolean(editingApt) && (actualRole === 'collaborateur' || actualRole === 'secretaire')) && (
                      <button
                        type="button"
                        onClick={() => {
                          setModalPatientPickerOpen(true);
                          setModalPatientSearch('');
                          window.setTimeout(() => modalPatientSearchRef.current?.focus(), 40);
                        }}
                        className="shrink-0 rounded-md border border-sky-200 dark:border-sky-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50"
                      >
                        Rechercher
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        ref={modalPatientSearchRef}
                        type="text"
                        disabled={Boolean(editingApt && (actualRole === 'collaborateur' || actualRole === 'secretaire'))}
                        value={modalPatientSearch}
                        onChange={(e) => setModalPatientSearch(e.target.value)}
                        placeholder="Tapez un nom, prénom, N° dossier ou téléphone..."
                        className="w-full rounded-lg border border-sky-300 dark:border-sky-700 bg-white dark:bg-slate-800 pl-8 pr-8 py-2 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none disabled:opacity-60"
                      />
                      {modalPatientSearch && (
                        <button
                          type="button"
                          aria-label="Effacer la recherche patient"
                          onClick={() => {
                            setModalPatientSearch('');
                            modalPatientSearchRef.current?.focus();
                          }}
                          className="min-h-[28px] min-w-[28px] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 divide-y divide-slate-100 dark:divide-slate-700/70">
                      {modalFilteredPatients.length === 0 ? (
                        <p className="p-3 text-center text-[11px] text-slate-500 dark:text-slate-400">
                          Aucun patient trouvé pour « {modalPatientSearch} ».
                        </p>
                      ) : (
                        modalFilteredPatients.map((p) => {
                          const isSelected = p.id === formState.patientId;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setFormState({ ...formState, patientId: p.id });
                                setModalPatientSearch('');
                                setModalPatientPickerOpen(false);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                                isSelected
                                  ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-100 font-semibold'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium">
                                  {p.firstName} {p.lastName}
                                </p>
                                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                  {p.fileNumber} {p.phone ? `· ${p.phone}` : ''}
                                </p>
                              </div>
                              {isSelected && <Check className="h-3.5 w-3.5 text-sky-600 shrink-0" />}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Praticien</label>
                  <select
                    disabled={actualRole === 'collaborateur'}
                    value={formState.practitionerId}
                    onChange={(e) => setFormState({ ...formState, practitionerId: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-slate-900 dark:text-slate-100 disabled:opacity-60"
                  >
                    {practitioners.map((p) => (
                      <option key={p.uid} value={p.uid}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Fauteuil</label>
                  <select
                    disabled={Boolean(editingApt && actualRole === 'collaborateur')}
                    value={formState.chair}
                    onChange={(e) => setFormState({ ...formState, chair: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-slate-900 dark:text-slate-100 disabled:opacity-60"
                  >
                    {chairs.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={formState.date}
                    onChange={(e) => setFormState({ ...formState, date: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Heure</label>
                  <input
                    type="time"
                    required
                    value={formState.startTime}
                    onChange={(e) => setFormState({ ...formState, startTime: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Durée</label>
                  <select
                    value={formState.durationMinutes}
                    onChange={(e) =>
                      setFormState({ ...formState, durationMinutes: Number(e.target.value) })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  >
                    {[15, 30, 45, 60, 90, 120].map((d) => (
                      <option key={d} value={d}>
                        {d} min
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Type d'acte</label>
                  <select
                    value={formState.actType}
                    onChange={(e) => {
                      const act = actsCatalog.find((a) => a.name === e.target.value);
                      setFormState({
                        ...formState,
                        actType: e.target.value,
                        durationMinutes: act?.defaultDuration || formState.durationMinutes,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    {actsCatalog.map((a) => (
                      <option key={a.id} value={a.name}>
                        {a.name} ({a.defaultDuration} min)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Statut</label>
                  <select
                    value={formState.status}
                    onChange={(e) =>
                      setFormState({ ...formState, status: e.target.value as AppointmentStatus })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {conflictingModalApt && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Chevauchement détecté avec <strong>{conflictingModalApt.patientName}</strong> ({conflictingModalApt.startTime}, {conflictingModalApt.durationMinutes} min · {conflictingModalApt.chair}).
                  </span>
                </div>
              )}

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  disabled={Boolean(editingApt && actualRole === 'collaborateur')}
                  checked={formState.isUrgent}
                  onChange={(e) => setFormState({ ...formState, isUrgent: e.target.checked })}
                  className="rounded border-slate-300 dark:border-slate-600 disabled:opacity-60"
                />
                <AlertCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                <span>Créneau d'urgence clinique</span>
              </label>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-200 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={formState.notes}
                  onChange={(e) => setFormState({ ...formState, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>

              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingApt}
                  onClick={() => setShowModal(false)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingApt}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  {savingApt ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WhatsApp Preview & Manual Send Modal */}
      {whatsappPreviewApt && (() => {
        const rawPhone = getAptPhone(whatsappPreviewApt);
        const waDigits = normalizePhoneDigitsForWhatsApp(rawPhone);
        const fallbackWaHref = buildWhatsAppUrl(rawPhone, whatsappPreviewText);
        return (
          <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/55 dark:bg-black/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
            <div className="my-auto w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[92dvh] overflow-y-auto space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/60 p-2 text-emerald-600 dark:text-emerald-400 shrink-0">
                    <MessageCircle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Envoyer message WhatsApp
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {whatsappPreviewApt.patientName} · <span className="font-mono">{rawPhone}</span>
                      {waDigits ? ` (wa.me/${waDigits})` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Fermer"
                  disabled={sendingWhatsappModal}
                  onClick={() => setWhatsappPreviewApt(null)}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2 text-[11px]">
                <span className="text-slate-600 dark:text-slate-300">
                  RDV : <strong>{formatDateFR(whatsappPreviewApt.date)}</strong> à{' '}
                  <strong className="font-mono">{whatsappPreviewApt.startTime}</strong> · {whatsappPreviewApt.actType}
                </span>
                <span
                  className={`font-semibold ${
                    isWhatsAppApiConfigured
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {isWhatsAppApiConfigured
                    ? `Meta Cloud API (${systemHealth?.whatsappGateway?.graphVersion || 'v25.0'})`
                    : 'Lien direct wa.me (API non configurée)'}
                </span>
              </div>

              {/* Sélection rapide de modèle */}
              <div className="space-y-1.5 text-xs">
                <p className="font-medium text-slate-700 dark:text-slate-300">
                  Modèles rapides de rappel
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {REMINDER_TEMPLATE_PRESETS.map((preset) => {
                    const formattedPreset = formatSmsReminderMessage(
                      preset.content,
                      whatsappPreviewApt,
                      clinicSettings
                    );
                    const isActive = whatsappPreviewText.trim() === formattedPreset.trim();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setWhatsappPreviewText(formattedPreset)}
                        className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition-colors flex items-center justify-between gap-2 ${
                          isActive
                            ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-semibold'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="truncate">{preset.label}</span>
                        {isActive && <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {isWhatsAppApiConfigured && effectiveMetaTemplateName && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-[11px]">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Format API Meta :
                  </span>
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
                    <button
                      type="button"
                      onClick={() => setWhatsappPreviewMode('text')}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                        whatsappPreviewMode === 'text'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Message texte personnalisé
                    </button>
                    <button
                      type="button"
                      onClick={() => setWhatsappPreviewMode('template')}
                      className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                        whatsappPreviewMode === 'template'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Template Meta ({effectiveMetaTemplateName})
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="whatsapp-modal-message"
                    className="font-medium text-slate-700 dark:text-slate-300"
                  >
                    Contenu du message
                  </label>
                  <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                    {whatsappPreviewText.length}/1000 car.
                  </span>
                </div>
                <textarea
                  id="whatsapp-modal-message"
                  rows={4}
                  maxLength={1000}
                  value={whatsappPreviewText}
                  onChange={(e) => setWhatsappPreviewText(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs leading-relaxed focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {/* Prévisualisation visuelle WhatsApp */}
              <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-[#efeae2] dark:bg-slate-800/80 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                  <span>Prévisualisation du message WhatsApp</span>
                  {whatsappPreviewMode === 'template' && effectiveMetaTemplateName && (
                    <span className="font-mono lowercase">
                      template: {effectiveMetaTemplateName} ({effectiveMetaTemplateLang})
                    </span>
                  )}
                </div>
                <div className="ml-auto max-w-[92%] rounded-xl rounded-tr-none bg-[#d9fdd3] dark:bg-emerald-900/70 px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 shadow-xs space-y-1.5">
                  {whatsappPreviewMode === 'template' && effectiveMetaTemplateName ? (
                    effectiveMetaTemplateNoParams ? (
                      <p className="leading-relaxed">
                        Template officiel Meta <strong>{effectiveMetaTemplateName}</strong> (langue{' '}
                        <code className="font-mono">{effectiveMetaTemplateLang}</code>, sans variables).
                      </p>
                    ) : (
                      <div className="space-y-1 leading-relaxed">
                        <p className="text-[11px] font-semibold text-emerald-900 dark:text-emerald-200">
                          Template Meta : {effectiveMetaTemplateName} ({effectiveMetaTemplateLang})
                        </p>
                        <p className="text-[11px]">
                          Variables transmises : <strong>{whatsappPreviewApt.patientName}</strong> ·{' '}
                          <strong>{formatDateFR(whatsappPreviewApt.date)}</strong> ·{' '}
                          <strong>{whatsappPreviewApt.startTime}</strong> ·{' '}
                          <strong>{whatsappPreviewApt.actType}</strong>
                        </p>
                      </div>
                    )
                  ) : (
                    <p className="whitespace-pre-wrap break-words leading-relaxed">
                      {whatsappPreviewText.trim() || '(Saisissez un message ci-dessus)'}
                    </p>
                  )}
                  <p className="text-right font-mono text-[10px] text-slate-500 dark:text-emerald-200/80">
                    {new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} ✓✓
                  </p>
                </div>
              </div>

              {whatsappPreviewError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 space-y-1.5 text-[11px] text-red-800 dark:text-red-200">
                  <p className="font-semibold">Erreur API WhatsApp :</p>
                  <p className="leading-relaxed">{whatsappPreviewError}</p>
                  {fallbackWaHref && (
                    <a
                      href={fallbackWaHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span>Ouvrir ce message directement dans WhatsApp (wa.me)</span>
                    </a>
                  )}
                </div>
              )}

              <div className="flex flex-wrap-reverse sm:flex-nowrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                {fallbackWaHref ? (
                  <a
                    href={fallbackWaHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span>Lien wa.me de secours</span>
                  </a>
                ) : (
                  <span />
                )}

                <div className="flex flex-wrap-reverse sm:flex-nowrap gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={sendingWhatsappModal}
                    onClick={() => setWhatsappPreviewApt(null)}
                    className="w-full sm:w-auto min-h-[42px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    disabled={sendingWhatsappModal || !whatsappPreviewText.trim()}
                    onClick={() => void handleConfirmSendWhatsAppModal()}
                    className="w-full sm:w-auto min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    <Send className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {sendingWhatsappModal
                        ? 'Envoi en cours...'
                        : isWhatsAppApiConfigured
                        ? 'Envoyer via WhatsApp API'
                        : 'Ouvrir dans WhatsApp'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      <ConfirmActionModal
        open={Boolean(pendingAptConfirm)}
        tone={
          pendingAptConfirm?.kind === 'delete-apt' ||
          pendingAptConfirm?.kind === 'delete-booking'
            ? 'danger'
            : pendingAptConfirm?.kind === 'booking-decision' &&
              pendingAptConfirm.decision === 'Validé'
            ? 'primary'
            : 'warning'
        }
        title={
          pendingAptConfirm?.kind === 'delete-apt'
            ? 'Supprimer ce rendez-vous ?'
            : pendingAptConfirm?.kind === 'delete-booking'
            ? 'Supprimer cette demande en ligne ?'
            : pendingAptConfirm?.kind === 'booking-decision'
            ? pendingAptConfirm.decision === 'Validé'
              ? 'Confirmer et valider la pré-réservation ?'
              : 'Refuser la pré-réservation ?'
            : pendingAptConfirm?.kind === 'status'
            ? `Marquer le rendez-vous « ${pendingAptConfirm.nextStatus} » ?`
            : 'Confirmer l’action'
        }
        description={
          pendingAptConfirm?.kind === 'delete-apt'
            ? `Le rendez-vous de ${pendingAptConfirm.apt.patientName} du ${formatDateFR(
                pendingAptConfirm.apt.date
              )} à ${pendingAptConfirm.apt.startTime} sera supprimé définitivement.`
            : pendingAptConfirm?.kind === 'delete-booking'
            ? `La demande de pré-réservation de ${pendingAptConfirm.patientName} sera supprimée définitivement.`
            : pendingAptConfirm?.kind === 'booking-decision'
            ? pendingAptConfirm.decision === 'Validé'
              ? `Confirmer la validation de la demande pour ${pendingAptConfirm.patientName} ?`
              : `Confirmer le refus de la demande pour ${pendingAptConfirm.patientName} ?`
            : pendingAptConfirm?.kind === 'status'
            ? `Confirmer le passage au statut « ${pendingAptConfirm.nextStatus} » pour ${pendingAptConfirm.apt.patientName} ?`
            : ''
        }
        confirmLabel={
          pendingAptConfirm?.kind === 'delete-apt' || pendingAptConfirm?.kind === 'delete-booking'
            ? 'Supprimer définitivement'
            : pendingAptConfirm?.kind === 'booking-decision'
            ? pendingAptConfirm.decision === 'Validé'
              ? 'Confirmer la validation'
              : 'Confirmer le refus'
            : 'Confirmer'
        }
        busy={confirmBusy}
        onCancel={() => setPendingAptConfirm(null)}
        onConfirm={() => void executePendingConfirm()}
      />

      {/* Dossier Patient 360° ouvert directement sur place sans quitter l'agenda */}
      {inlineDossierPatientId && (
        <div
          onClick={() => setInlineDossierPatientId(null)}
          className="fixed inset-0 z-40 flex flex-col bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs p-0 sm:p-4 pt-safe pb-safe overflow-y-auto"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Dossier patient depuis les rendez-vous"
            onClick={(e) => e.stopPropagation()}
            className="mx-auto w-full max-w-7xl flex-1 min-h-0 flex flex-col rounded-none sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#EDF2F7] dark:bg-slate-950 shadow-2xl overflow-hidden"
          >
            <div className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 px-2.5 py-1 text-[11px] font-semibold text-sky-800 dark:text-sky-300 whitespace-nowrap">
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                  <span>Dossier patient · Vue Agenda</span>
                </span>
                {selectedApt && selectedApt.patientId === inlineDossierPatientId && (
                  <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                    RDV : <strong className="text-slate-900 dark:text-slate-100">{formatDateFR(selectedApt.date)} à {selectedApt.startTime}</strong> · {selectedApt.actType} ({selectedApt.status})
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {selectedApt &&
                  selectedApt.patientId === inlineDossierPatientId &&
                  permissions.canEditAppointments && (
                    <>
                      {selectedApt.status === 'En attente' && (
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => void handleStatusChange(selectedApt, 'Confirmé')}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-60 whitespace-nowrap"
                        >
                          <Check className="h-3 w-3 shrink-0" />
                          <span>Confirmer RDV</span>
                        </button>
                      )}
                      {selectedApt.status !== "Arrivé en salle d'attente" &&
                        selectedApt.status !== 'Au fauteuil' &&
                        selectedApt.status !== 'Terminé' && (
                          <button
                            type="button"
                            disabled={busyAptId === selectedApt.id}
                            onClick={() => void handleStatusChange(selectedApt, "Arrivé en salle d'attente")}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-2.5 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-100 disabled:opacity-60 whitespace-nowrap"
                          >
                            <UserCheck className="h-3 w-3 shrink-0" />
                            <span>Arrivé</span>
                          </button>
                        )}
                      {selectedApt.status !== 'Au fauteuil' && selectedApt.status !== 'Terminé' && (
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => void handleStatusChange(selectedApt, 'Au fauteuil')}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/60 px-2.5 py-1.5 text-[11px] font-medium text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100 disabled:opacity-60 whitespace-nowrap"
                        >
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span>Au fauteuil</span>
                        </button>
                      )}
                      {selectedApt.status !== 'Terminé' && (
                        <button
                          type="button"
                          disabled={busyAptId === selectedApt.id}
                          onClick={() => void handleStatusChange(selectedApt, 'Terminé')}
                          className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
                        >
                          Terminé
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditAppointmentModal(selectedApt)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                      >
                        <Pencil className="h-3 w-3 shrink-0" />
                        <span>Modifier RDV</span>
                      </button>
                    </>
                  )}
                <button
                  type="button"
                  aria-label="Fermer le dossier"
                  onClick={() => setInlineDossierPatientId(null)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 px-3 py-1.5 text-[11px] font-semibold text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white whitespace-nowrap"
                >
                  <X className="h-3.5 w-3.5 shrink-0" />
                  <span>Fermer</span>
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5">
              <PatientsView
                key={inlineDossierPatientId}
                embeddedPatientId={inlineDossierPatientId}
                onCloseEmbedded={() => setInlineDossierPatientId(null)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
