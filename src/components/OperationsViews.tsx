import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Maximize2,
  MessageCircle,
  MessageSquare,
  Minimize2,
  Monitor,
  Pencil,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
  Wifi,
  X,
} from 'lucide-react';
import { useClinic } from '../context/ClinicContext';
import firebaseConfig from '../../firebase-applet-config.json';
import { useFullscreen } from '../hooks/useFullscreen';
import { AccessDeniedView } from './AccessDeniedView';
import { ConfirmActionModal } from './ConfirmActionModal';
import { QuickImagingCaptureModal } from './QuickImagingCaptureModal';
import {
  clearWebhookDiagnostics,
  clearWhatsAppServerConfig,
  DEFAULT_STANDALONE_HOSTING_URL,
  DeploymentStatusReport,
  fetchDeploymentStatus,
  fetchSystemHealthWithLatency,
  fetchWebhookDiagnostics,
  GatewayVerificationReport,
  getConfiguredApiBaseUrl,
  getRuntimeIndependenceInfo,
  saveWhatsAppServerConfig,
  sendSmsViaGateway,
  sendWhatsAppViaGateway,
  setConfiguredApiBaseUrl,
  SystemHealthReport,
  testWebhookEndpoint,
  verifyMessagingGateways,
  WebhookDiagnosticsResponse,
  WebhookTestResult,
} from '../lib/smsGateway';
import { getMobileRuntimeDiagnostics, MobileRuntimeDiagnostics } from '../lib/capacitorBridge';
import { formatStaffDisplayLogin, generateSecurePassword } from '../lib/authIdentifier';
import { DOCUMENT_TEMPLATES, STOMATOLOGY_MOLECULES } from '../data/dentalCatalog';
import { formatDateFR, formatMAD, generateSafeId, todayISO } from '../lib/formatters';
import {
  buildSmsUri,
  buildTelUri,
  buildWhatsAppUrl,
  DEFAULT_SMS_REMINDER_SETTINGS,
  formatSmsReminderMessage,
  isAppointmentDueForSmsReminder,
  META_TEMPLATE_PRESETS,
  REMINDER_TEMPLATE_PRESETS,
  resolveSmsReminderSettings,
  triggerExternalActionLink,
} from '../lib/smsReminders';
import {
  canAccessSection,
  CashClosure,
  Expense,
  InventoryItem,
  LabOrder,
  LabOrderStatus,
  MedicalDocType,
  MedicalDocument,
  PrescriptionLine,
  ROLE_LABELS,
  StaffMember,
  StaffRole,
  StockMovement,
} from '../types/dental';

// ============================================================================
// MODULE 6 : SUIVI DES TRAVAUX DE LABORATOIRE (PROTHÈSES)
// ============================================================================
export const LabOrdersView: React.FC = () => {
  const {
    user,
    activeRole,
    actualRole,
    staffProfile,
    patients,
    labOrders,
    permissions,
    saveRecord,
    removeRecord,
    openPatientFile,
    showToast,
  } = useClinic();
  const [showModal, setShowModal] = useState(false);
  const [labSearch, setLabSearch] = useState('');
  const [savingLabOrder, setSavingLabOrder] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [editingOrder, setEditingOrder] = useState<LabOrder | null>(null);
  const [savingEditOrder, setSavingEditOrder] = useState(false);
  const [confirmFitOrder, setConfirmFitOrder] = useState<LabOrder | null>(null);
  const [confirmSupplierPaidOrder, setConfirmSupplierPaidOrder] = useState<LabOrder | null>(null);
  const [deleteOrderTarget, setDeleteOrderTarget] = useState<LabOrder | null>(null);
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [form, setForm] = useState({
    patientId: '',
    labName: 'Laboratoire Atlas Prothèse',
    prosthesisType: 'Zircone' as LabOrder['prosthesisType'],
    shadeVita: 'A2',
    teeth: '16',
    impressionType: 'Fichier numérique STL' as 'Empreinte physique' | 'Fichier numérique STL',
    dueDate: todayISO(),
    nextAppointmentDate: todayISO(),
    labCost: 900,
    supplierInvoiceRef: '',
    notes: '',
  });
  const [editOrderForm, setEditOrderForm] = useState({
    labName: '',
    prosthesisType: 'Zircone' as LabOrder['prosthesisType'],
    shadeVita: '',
    teeth: '',
    impressionType: 'Fichier numérique STL' as 'Empreinte physique' | 'Fichier numérique STL',
    dueDate: '',
    nextAppointmentDate: '',
    labCost: 0,
    supplierInvoiceRef: '',
    notes: '',
  });

  const today = todayISO();

  const labPatientById = useMemo(
    () => new Map(patients.map((p) => [p.id, p])),
    [patients]
  );

  const resolveLabPatientName = (patientId: string, fallbackName: string) => {
    const pat = labPatientById.get(patientId);
    if (!pat) return fallbackName;
    return pat.fullName || `${pat.firstName || ''} ${pat.lastName || ''}`.trim() || fallbackName;
  };

  const filteredLabOrders = useMemo(() => {
    const q = labSearch.trim().toLowerCase();
    if (!q) return labOrders;
    return labOrders.filter((o) => {
      const pat = labPatientById.get(o.patientId);
      const liveName = pat
        ? pat.fullName || `${pat.firstName || ''} ${pat.lastName || ''}`.trim() || o.patientName
        : o.patientName;
      return `${o.orderNumber} ${liveName} ${o.patientName} ${o.patientFileNumber || ''} ${o.practitionerName || ''} ${o.labName} ${o.labPhone || ''} ${o.prosthesisType} ${o.shadeVita || ''} ${o.teeth || ''} ${o.notes || ''} ${o.status}`
        .toLowerCase()
        .includes(q);
    });
  }, [labOrders, labSearch, labPatientById]);

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !permissions.canManageLabOrders || savingLabOrder) return;
    const pat = patients.find((p) => p.id === form.patientId) || patients[0];
    if (!pat) {
      showToast("Créez d'abord un dossier patient.", 'error');
      return;
    }
    const safeLabName = form.labName.trim().slice(0, 120);
    if (!safeLabName) {
      showToast('Veuillez saisir le nom du laboratoire.', 'error');
      return;
    }
    const year = new Date().getFullYear();
    const maxSeq = labOrders.reduce((max, o) => {
      const m = /-(\d+)$/.exec(o.orderNumber || '');
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
    setSavingLabOrder(true);
    try {
      await saveRecord(
        'labOrders',
        generateSafeId('lab'),
        {
          orderNumber: `LAB-${year}-${String(maxSeq + 1).padStart(3, '0')}`,
          patientId: pat.id,
          patientName: `${pat.firstName} ${pat.lastName}`.trim().slice(0, 150),
          practitionerId: user.uid,
          practitionerName: (staffProfile?.displayName || 'Praticien').slice(0, 120),
          labName: safeLabName,
          prosthesisType: form.prosthesisType,
          shadeVita: form.shadeVita.trim().slice(0, 20),
          teeth: form.teeth.trim().slice(0, 60),
          impressionType: form.impressionType,
          sentDate: today,
          dueDate: form.dueDate,
          nextAppointmentDate: form.nextAppointmentDate,
          status: 'Envoyé',
          labCost: Math.max(0, Number(form.labCost) || 0),
          supplierInvoiceRef: form.supplierInvoiceRef.trim().slice(0, 60),
          supplierPaid: false,
          notes: form.notes.trim().slice(0, 400),
          createdBy: user.uid,
        },
        true
      );
      setShowModal(false);
      showToast('Ordre de fabrication prothétique enregistré.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'enregistrement de la fiche prothétique.", 'error');
    } finally {
      setSavingLabOrder(false);
    }
  };

  const openEditLabOrder = (o: LabOrder) => {
    setEditOrderForm({
      labName: o.labName || '',
      prosthesisType: o.prosthesisType || 'Zircone',
      shadeVita: o.shadeVita || '',
      teeth: o.teeth || '',
      impressionType: o.impressionType || 'Fichier numérique STL',
      dueDate: o.returnDate || o.dueDate || '',
      nextAppointmentDate: o.fittingDate || o.nextAppointmentDate || '',
      labCost: Number(o.labCost) || 0,
      supplierInvoiceRef: o.supplierInvoiceRef || '',
      notes: o.notes || '',
    });
    setEditingOrder(o);
  };

  const handleSaveEditLabOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder || !permissions.canManageLabOrders || savingEditOrder) return;
    if (actualRole === 'titulaire' && !editOrderForm.labName.trim()) {
      showToast('Veuillez saisir le nom du laboratoire.', 'error');
      return;
    }
    setSavingEditOrder(true);
    try {
      const baseUpdate: Record<string, unknown> = {
        dueDate: editOrderForm.dueDate,
        nextAppointmentDate: editOrderForm.nextAppointmentDate,
        labCost: Math.max(0, Number(editOrderForm.labCost) || 0),
        supplierInvoiceRef: editOrderForm.supplierInvoiceRef.trim().slice(0, 60),
        notes: editOrderForm.notes.trim().slice(0, 400),
      };
      if (actualRole === 'titulaire') {
        baseUpdate.labName = editOrderForm.labName.trim().slice(0, 120);
        baseUpdate.prosthesisType = editOrderForm.prosthesisType;
        baseUpdate.shadeVita = editOrderForm.shadeVita.trim().slice(0, 20);
        baseUpdate.teeth = editOrderForm.teeth.trim().slice(0, 60);
        baseUpdate.impressionType = editOrderForm.impressionType;
      }
      await saveRecord('labOrders', editingOrder.id, baseUpdate, false);
      setEditingOrder(null);
      showToast('Fiche prothétique mise à jour.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la modification de la fiche prothétique.', 'error');
    } finally {
      setSavingEditOrder(false);
    }
  };

  const updateOrderStatus = async (order: LabOrder, status: LabOrderStatus) => {
    if (!permissions.canManageLabOrders || busyOrderId === order.id) return;
    setBusyOrderId(order.id);
    try {
      await saveRecord('labOrders', order.id, { status }, false);
      showToast(`Statut prothèse : ${status}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la mise à jour du statut.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  const executeToggleSupplierPaid = async (order: LabOrder) => {
    if (!permissions.canManageLabOrders || busyOrderId === order.id) return;
    setBusyOrderId(order.id);
    try {
      await saveRecord(
        'labOrders',
        order.id,
        { supplierPaid: !order.supplierPaid },
        false
      );
      showToast(
        !order.supplierPaid ? 'Facture laboratoire marquée payée.' : 'Paiement laboratoire marqué non réglé.',
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la mise à jour du paiement labo.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleConfirmDeleteLabOrder = async () => {
    if (!deleteOrderTarget || actualRole !== 'titulaire' || deletingOrder) return;
    setDeletingOrder(true);
    try {
      await removeRecord('labOrders', deleteOrderTarget.id);
      setDeleteOrderTarget(null);
      showToast('Fiche prothétique supprimée.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Impossible de supprimer cette fiche prothétique.', 'error');
    } finally {
      setDeletingOrder(false);
    }
  };

  if (!canAccessSection(activeRole, 'lab-orders')) {
    return <AccessDeniedView sectionLabel="Laboratoire de Prothèses" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Laboratoire de Prothèses & Contrôle Fournisseurs ({labOrders.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Suivi complet des prothèses (Patient, N° P, Praticien, Laboratoire, Tél, Dates envoi/retour/pose, Type, Teinte, Dents, Payé, Statut, Observation)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial min-w-0">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={labSearch}
              onChange={(e) => setLabSearch(e.target.value)}
              placeholder="Patient, N° P, labo, teinte..."
              className="w-full sm:w-56 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>
          {permissions.canManageLabOrders && (
            <button
              type="button"
              onClick={() => {
                if (patients.length === 0) {
                  showToast("Créez d'abord un dossier patient.", 'error');
                  return;
                }
                setForm({ ...form, patientId: patients[0]?.id || '', supplierInvoiceRef: '' });
                setShowModal(true);
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Nouvelle Fiche Prothétique</span>
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                <th className="px-3 py-3 font-medium">Patient</th>
                <th className="px-3 py-3 font-medium">Num P</th>
                <th className="px-3 py-3 font-medium">Praticien</th>
                <th className="px-3 py-3 font-medium">Laboratoire</th>
                <th className="px-3 py-3 font-medium">Laboratoire tel</th>
                <th className="px-3 py-3 font-medium">Date d'envoi</th>
                <th className="px-3 py-3 font-medium">Date de retour</th>
                <th className="px-3 py-3 font-medium">Date de pose</th>
                <th className="px-3 py-3 font-medium">Types de prothèse</th>
                <th className="px-3 py-3 font-medium">Teinte</th>
                <th className="px-3 py-3 font-medium">Dents</th>
                <th className="px-3 py-3 font-medium text-center">Payé</th>
                <th className="px-3 py-3 font-medium">Statut</th>
                <th className="px-3 py-3 font-medium">Observation</th>
                {(permissions.canManageLabOrders || actualRole === 'titulaire') && (
                  <th className="px-3 py-3 font-medium text-right">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredLabOrders.length === 0 ? (
                <tr>
                  <td colSpan={permissions.canManageLabOrders || actualRole === 'titulaire' ? 15 : 14} className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400 whitespace-normal">
                    {labOrders.length === 0
                      ? 'Aucune prothèse enregistrée dans le fichier importé (protheses_5a69e534.csv contient 0 ligne de données). Cliquez sur « Nouvelle Fiche Prothétique » pour ajouter une commande.'
                      : 'Aucune commande prothétique ne correspond à votre recherche.'}
                  </td>
                </tr>
              ) : (
                filteredLabOrders.map((o) => {
                  const returnIso = o.returnDate || o.dueDate || '';
                  const fittingIso = o.fittingDate || o.nextAppointmentDate || '';
                  const isLate =
                    Boolean(returnIso && returnIso < today) &&
                    o.status !== 'Reçu au cabinet' &&
                    o.status !== 'Validé posé';
                  return (
                    <tr key={o.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          onClick={() => openPatientFile(o.patientId)}
                          className="font-semibold text-sky-700 dark:text-sky-400 hover:underline text-left"
                          title="Ouvrir le dossier patient 360°"
                        >
                          {resolveLabPatientName(o.patientId, o.patientName)}
                        </button>
                        <p className="text-[11px] font-mono text-slate-400">{o.orderNumber}</p>
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-600 dark:text-slate-300">
                        {o.patientFileNumber || '—'}
                      </td>
                      <td className="px-3 py-3 text-slate-700 dark:text-slate-300">
                        {o.practitionerName || '—'}
                      </td>
                      <td className="px-3 py-3 font-medium text-slate-800 dark:text-slate-200">
                        {o.labName}
                        {permissions.canViewFinancialTotals && o.labCost > 0 && (
                          <span className="ml-1.5 text-[11px] font-mono text-slate-500">({formatMAD(o.labCost)})</span>
                        )}
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-600 dark:text-slate-300">
                        {o.labPhone || '—'}
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {o.sentDate ? formatDateFR(o.sentDate) : '—'}
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums">
                        <span className="text-slate-800 dark:text-slate-200">
                          {returnIso ? formatDateFR(returnIso) : '—'}
                        </span>
                        {isLate && (
                          <span className="ml-1.5 inline-flex items-center gap-1 text-[11px] font-sans font-semibold text-red-700 dark:text-red-400">
                            <AlertTriangle className="h-3 w-3" /> Retard
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {fittingIso ? formatDateFR(fittingIso) : '—'}
                      </td>
                      <td className="px-3 py-3 text-slate-700 dark:text-slate-200">
                        {o.prosthesisType}
                        {o.impressionType ? (
                          <span className="block text-[10px] text-slate-400">{o.impressionType}</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-700 dark:text-slate-300">
                        {o.shadeVita || '—'}
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-700 dark:text-slate-300">
                        {o.teeth || '—'}
                      </td>
                      <td className="px-3 py-3 text-center">
                        <button
                          type="button"
                          disabled={!permissions.canManageLabOrders || busyOrderId === o.id}
                          onClick={() => setConfirmSupplierPaidOrder(o)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border disabled:opacity-60 disabled:cursor-not-allowed ${
                            o.supplierPaid
                              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                              : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {o.supplierPaid ? 'Oui (Payé)' : 'Non'}
                        </button>
                      </td>
                      <td className="px-3 py-3">
                        <select
                          disabled={!permissions.canManageLabOrders || busyOrderId === o.id}
                          value={o.status}
                          onChange={(e) => void updateOrderStatus(o, e.target.value as LabOrderStatus)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-1 text-xs disabled:opacity-60"
                        >
                          {(
                            [
                              'Envoyé',
                              'Au labo',
                              'Reçu au cabinet',
                              'En essayage',
                              'Validé posé',
                              'Retour pour correction',
                            ] as LabOrderStatus[]
                          ).map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-3 text-slate-600 dark:text-slate-300 max-w-xs truncate whitespace-normal">
                        {o.notes || '—'}
                      </td>
                      {(permissions.canManageLabOrders || actualRole === 'titulaire') && (
                        <td className="px-3 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {permissions.canManageLabOrders && o.status !== 'Validé posé' && (
                              <button
                                type="button"
                                disabled={busyOrderId === o.id}
                                onClick={() => setConfirmFitOrder(o)}
                                title="Confirmer la pose de la prothèse"
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 disabled:opacity-60"
                              >
                                <Check className="h-3 w-3" />
                                <span>Confirmer posé</span>
                              </button>
                            )}
                            {permissions.canManageLabOrders && (
                              <button
                                type="button"
                                disabled={busyOrderId === o.id}
                                onClick={() => openEditLabOrder(o)}
                                title="Modifier cette fiche prothétique"
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60"
                              >
                                <Pencil className="h-3 w-3" />
                                <span>Modifier</span>
                              </button>
                            )}
                            {actualRole === 'titulaire' && (
                              <button
                                type="button"
                                disabled={busyOrderId === o.id}
                                onClick={() => setDeleteOrderTarget(o)}
                                title="Supprimer cette fiche prothétique"
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-60"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Nouvelle Commande Prothétique</h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setShowModal(false)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateOrder} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={form.patientId}
                  onChange={(e) => setForm({ ...form, patientId: e.target.value })}
                  className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.firstName} {p.lastName}
                    </option>
                  ))}
                </select>
                <input
                  required
                  placeholder="Nom du laboratoire"
                  value={form.labName}
                  onChange={(e) => setForm({ ...form, labName: e.target.value })}
                  className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={form.prosthesisType}
                  onChange={(e) =>
                    setForm({ ...form, prosthesisType: e.target.value as LabOrder['prosthesisType'] })
                  }
                  className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  {['Zircone', 'Céramo-métallique', 'E-max', 'Squeletté', 'Résine amovible', 'Gouttière', 'Sur implant'].map(
                    (t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    )
                  )}
                </select>
                <input
                  placeholder="Teinte VITA (A2)"
                  value={form.shadeVita}
                  onChange={(e) => setForm({ ...form, shadeVita: e.target.value })}
                  className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
                />
                <input
                  placeholder="Dents (16, 26)"
                  value={form.teeth}
                  onChange={(e) => setForm({ ...form, teeth: e.target.value })}
                  className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Flux d'empreinte</label>
                  <select
                    value={form.impressionType}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        impressionType: e.target.value as 'Empreinte physique' | 'Fichier numérique STL',
                      })
                    }
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  >
                    <option value="Fichier numérique STL">Fichier STL</option>
                    <option value="Empreinte physique">Empreinte physique</option>
                  </select>
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Coût labo (MAD)</label>
                  <input
                    type="number"
                    min={0}
                    placeholder="Coût MAD"
                    value={form.labCost}
                    onChange={(e) => setForm({ ...form, labCost: Number(e.target.value) })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Livraison souhaitée</label>
                  <input
                    type="date"
                    value={form.dueDate}
                    onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">RDV essayage patient</label>
                  <input
                    type="date"
                    value={form.nextAppointmentDate}
                    onChange={(e) => setForm({ ...form, nextAppointmentDate: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Réf. facture labo</label>
                  <input
                    placeholder="Optionnel"
                    value={form.supplierInvoiceRef}
                    onChange={(e) => setForm({ ...form, supplierInvoiceRef: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
              <textarea
                rows={2}
                placeholder="Instructions prothésiste..."
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingLabOrder}
                  onClick={() => setShowModal(false)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingLabOrder}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingLabOrder ? 'Création...' : 'Créer la fiche'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingOrder && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Modifier la Fiche Prothétique ({editingOrder.orderNumber})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Patient : {resolveLabPatientName(editingOrder.patientId, editingOrder.patientName)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setEditingOrder(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSaveEditLabOrder} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Laboratoire</label>
                  <input
                    required
                    disabled={actualRole !== 'titulaire'}
                    value={editOrderForm.labName}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, labName: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Type de prothèse</label>
                  <select
                    disabled={actualRole !== 'titulaire'}
                    value={editOrderForm.prosthesisType}
                    onChange={(e) =>
                      setEditOrderForm({ ...editOrderForm, prosthesisType: e.target.value as LabOrder['prosthesisType'] })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 disabled:opacity-60"
                  >
                    {['Zircone', 'Céramo-métallique', 'E-max', 'Squeletté', 'Résine amovible', 'Gouttière', 'Sur implant'].map(
                      (t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      )
                    )}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Teinte VITA</label>
                  <input
                    disabled={actualRole !== 'titulaire'}
                    value={editOrderForm.shadeVita}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, shadeVita: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Dents</label>
                  <input
                    disabled={actualRole !== 'titulaire'}
                    value={editOrderForm.teeth}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, teeth: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Coût labo (MAD)</label>
                  <input
                    type="number"
                    min={0}
                    value={editOrderForm.labCost}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, labCost: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date de retour</label>
                  <input
                    type="date"
                    value={editOrderForm.dueDate}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, dueDate: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">RDV pose patient</label>
                  <input
                    type="date"
                    value={editOrderForm.nextAppointmentDate}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, nextAppointmentDate: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Réf. facture labo</label>
                  <input
                    value={editOrderForm.supplierInvoiceRef}
                    onChange={(e) => setEditOrderForm({ ...editOrderForm, supplierInvoiceRef: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Observation</label>
                <textarea
                  rows={2}
                  value={editOrderForm.notes}
                  onChange={(e) => setEditOrderForm({ ...editOrderForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingEditOrder}
                  onClick={() => setEditingOrder(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEditOrder}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingEditOrder ? 'Enregistrement...' : 'Enregistrer les modifications'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(confirmFitOrder)}
        tone="primary"
        title="Confirmer la pose de la prothèse"
        message={
          confirmFitOrder
            ? `Confirmer que le travail prothétique ${confirmFitOrder.orderNumber} (${confirmFitOrder.prosthesisType}) a été posé et validé en bouche pour ${resolveLabPatientName(confirmFitOrder.patientId, confirmFitOrder.patientName)} ?`
            : ''
        }
        details={
          confirmFitOrder
            ? [
                `Laboratoire : ${confirmFitOrder.labName}`,
                `Dents : ${confirmFitOrder.teeth || '—'} · Teinte : ${confirmFitOrder.shadeVita || '—'}`,
              ]
            : undefined
        }
        confirmLabel="Confirmer posé"
        busy={Boolean(confirmFitOrder && busyOrderId === confirmFitOrder.id)}
        onCancel={() => setConfirmFitOrder(null)}
        onConfirm={async () => {
          if (!confirmFitOrder) return;
          const target = confirmFitOrder;
          setConfirmFitOrder(null);
          await updateOrderStatus(target, 'Validé posé');
        }}
      />

      <ConfirmActionModal
        open={Boolean(confirmSupplierPaidOrder)}
        tone={confirmSupplierPaidOrder?.supplierPaid ? 'warning' : 'primary'}
        title={
          confirmSupplierPaidOrder?.supplierPaid
            ? 'Marquer la facture laboratoire non réglée ?'
            : 'Confirmer le paiement du laboratoire'
        }
        message={
          confirmSupplierPaidOrder
            ? confirmSupplierPaidOrder.supplierPaid
              ? `Voulez-vous repasser la fiche ${confirmSupplierPaidOrder.orderNumber} (${confirmSupplierPaidOrder.labName}) en « Non réglée » ?`
              : `Confirmer le règlement fournisseur de ${formatMAD(confirmSupplierPaidOrder.labCost)} au laboratoire ${confirmSupplierPaidOrder.labName} ?`
            : ''
        }
        confirmLabel={confirmSupplierPaidOrder?.supplierPaid ? 'Marquer non réglé' : 'Confirmer le paiement'}
        busy={Boolean(confirmSupplierPaidOrder && busyOrderId === confirmSupplierPaidOrder.id)}
        onCancel={() => setConfirmSupplierPaidOrder(null)}
        onConfirm={async () => {
          if (!confirmSupplierPaidOrder) return;
          const target = confirmSupplierPaidOrder;
          setConfirmSupplierPaidOrder(null);
          await executeToggleSupplierPaid(target);
        }}
      />

      <ConfirmActionModal
        open={Boolean(deleteOrderTarget)}
        tone="danger"
        title="Supprimer cette fiche prothétique"
        message={
          deleteOrderTarget
            ? `Êtes-vous sûr de vouloir supprimer la fiche ${deleteOrderTarget.orderNumber} (${deleteOrderTarget.prosthesisType} · ${resolveLabPatientName(deleteOrderTarget.patientId, deleteOrderTarget.patientName)}) ?`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={deletingOrder}
        onCancel={() => setDeleteOrderTarget(null)}
        onConfirm={handleConfirmDeleteLabOrder}
      />
    </div>
  );
};

// ============================================================================
// MODULE 7 : DOCUMENTS MÉDICAUX, ORDONNANCES & FEUILLES DE SOINS
// ============================================================================
export const DocumentsView: React.FC = () => {
  const {
    user,
    activeRole,
    actualRole,
    staffProfile,
    patients,
    selectedPatientId: contextSelectedPatientId,
    medicalDocuments,
    invoices,
    permissions,
    saveRecord,
    removeRecord,
    ensureCsvPatientSynced,
    logActivity,
    setPrintableDoc,
    openPatientFile,
    showToast,
  } = useClinic();

  const [selectedPatientId, setSelectedPatientId] = useState(
    contextSelectedPatientId || patients[0]?.id || ''
  );
  const [docType, setDocType] = useState<MedicalDocType>('Ordonnance');
  const [title, setTitle] = useState('Ordonnance Stomatologique');
  const [bodyText, setBodyText] = useState('');
  const [prescriptions, setPrescriptions] = useState<PrescriptionLine[]>([
    STOMATOLOGY_MOLECULES[0].items[0],
  ]);
  const [certDurationDays, setCertDurationDays] = useState<number>(2);
  const [certCategory, setCertCategory] = useState<'Initial' | 'Prolongation'>('Initial');
  const [feeNoteAmount, setFeeNoteAmount] = useState<number>(300);
  const [feeNoteMethod, setFeeNoteMethod] = useState<string>('Espèce');

  const [historyCategory, setHistoryCategory] = useState<'ALL' | 'Ordonnance' | 'Certificat médical' | 'Feuille de soins' | "Note d'honoraires">('ALL');
  const [historySearch, setHistorySearch] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);
  const [docPage, setDocPage] = useState(1);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [editingDoc, setEditingDoc] = useState<MedicalDocument | null>(null);
  const [editDocForm, setEditDocForm] = useState<{
    title: string;
    bodyText: string;
    prescriptions: PrescriptionLine[];
  }>({
    title: '',
    bodyText: '',
    prescriptions: [],
  });
  const [savingDocEdit, setSavingDocEdit] = useState(false);
  const [deleteDocTarget, setDeleteDocTarget] = useState<MedicalDocument | null>(null);
  const [deletingDoc, setDeletingDoc] = useState(false);
  const DOC_PAGE_SIZE = 30;

  useEffect(() => {
    if (contextSelectedPatientId && patients.some((p) => p.id === contextSelectedPatientId)) {
      setSelectedPatientId(contextSelectedPatientId);
    } else if (!selectedPatientId && patients[0]?.id) {
      setSelectedPatientId(patients[0].id);
    }
  }, [contextSelectedPatientId, patients, selectedPatientId]);

  const activePatient = patients.find((p) => p.id === selectedPatientId) || patients[0];

  const handleSelectDocType = (type: MedicalDocType) => {
    setDocType(type);
    if (type === 'Ordonnance') {
      setTitle('Ordonnance Médicamenteuse');
      setBodyText('');
    } else if (type === 'Certificat médical') {
      setTitle(`Certificat médical (${certCategory}) · ${certDurationDays} jour${certDurationDays > 1 ? 's' : ''}`);
      setBodyText(
        `Je soussigné(e), Docteur en Chirurgie Dentaire, certifie après examen clinique que l'état bucco-dentaire du/de la patient(e) nécessite un repos / arrêt de ${certDurationDays} jour(s) à compter de ce jour (Type : ${certCategory}).`
      );
    } else if (type === "Note d'honoraires") {
      setTitle(`Note d'honoraires · ${feeNoteAmount.toLocaleString('fr-FR')} MAD (${feeNoteMethod})`);
      setBodyText('Consultation & soins bucco-dentaires réalisés au cabinet.');
    } else {
      const tpl = DOCUMENT_TEMPLATES[type];
      setTitle(tpl?.title || type);
      setBodyText(tpl?.body || '');
    }
  };

  const addMolecule = (line: PrescriptionLine) => {
    if (prescriptions.length >= 20) {
      showToast('Limite maximale de 20 lignes par ordonnance atteinte.', 'info');
      return;
    }
    setPrescriptions((prev) => [...prev, { ...line }]);
  };

  const handleSaveAndPrint = async () => {
    if (!user || savingDoc) return;
    if (!activePatient) {
      showToast("Créez d'abord un dossier patient.", 'error');
      return;
    }
    const safeTitle = title.trim().slice(0, 160) || docType;
    const safeBodyText = bodyText.trim().slice(0, 3000);
    const safePrescriptions = docType === 'Ordonnance' ? prescriptions.slice(0, 20) : [];

    setSavingDoc(true);
    try {
      const activePatientName =
        activePatient.fullName ||
        `${activePatient.firstName || ''} ${activePatient.lastName || ''}`.trim() ||
        'Patient';
      const formattedFileRef = activePatient.fileNumber
        ? /^(P\.|PAT-)/i.test(activePatient.fileNumber)
          ? activePatient.fileNumber
          : `P.${activePatient.fileNumber}`
        : undefined;

      if (permissions.canCreateMedicalDocs) {
        await saveRecord(
          'medicalDocuments',
          generateSafeId('doc'),
          {
            patientId: activePatient.id,
            patientName: activePatientName.slice(0, 150),
            practitionerId: user.uid,
            practitionerName: (staffProfile?.displayName || 'Praticien').slice(0, 120),
            docType,
            date: todayISO(),
            title: safeTitle,
            prescriptions: safePrescriptions,
            bodyText: safeBodyText,
            createdBy: user.uid,
          },
          true
        );
      }

      const patientLastInv = invoices
        .filter((i) => i.patientId === activePatient.id && i.status !== 'Annulée')
        .sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''))[0];
      setPrintableDoc({
        kind:
          docType === 'Ordonnance'
            ? 'prescription'
            : docType === 'Feuille de soins'
            ? 'care-sheet'
            : docType === "Note d'honoraires"
            ? 'fee-note'
            : 'certificate',
        title: safeTitle,
        subtitle:
          docType === 'Certificat médical'
            ? `Type : ${certCategory} · Durée : ${certDurationDays} jour(s)`
            : undefined,
        reference: formattedFileRef,
        date: todayISO(),
        patientName: activePatientName,
        patientCin: activePatient.cin,
        patientPhone: activePatient.phone,
        patientInsurance: `${activePatient.insuranceType} (${activePatient.coverageRate}%)`,
        patientInsuranceNumber: activePatient.insuranceNumber,
        practitionerName: staffProfile?.displayName || 'Chirurgien-Dentiste',
        prescriptions: docType === 'Ordonnance' ? safePrescriptions : undefined,
        bodyText: safeBodyText,
        items:
          docType === 'Feuille de soins' && patientLastInv
            ? patientLastInv.items.map((it) => ({
                label: it.actName,
                tooth: it.tooth,
                qty: it.quantity,
                unitPrice: it.unitPrice,
                total: it.total,
              }))
            : undefined,
        totalAmount:
          docType === "Note d'honoraires"
            ? feeNoteAmount
            : docType === 'Feuille de soins' && patientLastInv
            ? patientLastInv.totalAmount
            : undefined,
        paidAmount: docType === "Note d'honoraires" ? feeNoteAmount : undefined,
        paymentMethod: docType === "Note d'honoraires" ? feeNoteMethod : undefined,
      });
      showToast(
        permissions.canCreateMedicalDocs
          ? 'Document généré et archivé.'
          : 'Aperçu A4 généré pour impression.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la génération du document.', 'error');
    } finally {
      setSavingDoc(false);
    }
  };

  const docTypeCounts = useMemo(() => {
    const counts = {
      ALL: medicalDocuments.length,
      Ordonnance: 0,
      'Certificat médical': 0,
      'Feuille de soins': 0,
      "Note d'honoraires": 0,
    };
    medicalDocuments.forEach((d) => {
      if (d.docType === 'Ordonnance') counts.Ordonnance += 1;
      else if (d.docType === 'Certificat médical') counts['Certificat médical'] += 1;
      else if (d.docType === 'Feuille de soins') counts['Feuille de soins'] += 1;
      else if (d.docType === "Note d'honoraires") counts["Note d'honoraires"] += 1;
    });
    return counts;
  }, [medicalDocuments]);

  const docPatientById = useMemo(
    () => new Map(patients.map((p) => [p.id, p])),
    [patients]
  );

  const resolveDocPatientName = (patientId: string, fallbackName: string) => {
    const pat = docPatientById.get(patientId);
    if (!pat) return fallbackName;
    return pat.fullName || `${pat.firstName || ''} ${pat.lastName || ''}`.trim() || fallbackName;
  };

  const filteredDocuments = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return medicalDocuments.filter((d) => {
      if (historyCategory !== 'ALL' && d.docType !== historyCategory) return false;
      if (!q) return true;
      const pat = docPatientById.get(d.patientId);
      const liveName = pat
        ? pat.fullName || `${pat.firstName || ''} ${pat.lastName || ''}`.trim() || d.patientName
        : d.patientName;
      return `${d.title} ${d.docType} ${liveName} ${d.patientName} ${d.patientFileNumber || ''} ${d.practitionerName || ''} ${d.actsText || ''} ${d.medicationsText || ''} ${d.bodyText || ''} ${d.certificateType || ''} ${d.careSheetFund || ''} ${d.paymentMethod || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [medicalDocuments, historyCategory, historySearch, docPatientById]);

  useEffect(() => {
    setDocPage(1);
  }, [historyCategory, historySearch]);

  const totalDocPages = Math.max(1, Math.ceil(filteredDocuments.length / DOC_PAGE_SIZE));
  const safeDocPage = Math.min(docPage, totalDocPages);
  const paginatedDocuments = useMemo(() => {
    const start = (safeDocPage - 1) * DOC_PAGE_SIZE;
    return filteredDocuments.slice(start, start + DOC_PAGE_SIZE);
  }, [filteredDocuments, safeDocPage]);

  if (!canAccessSection(activeRole, 'documents')) {
    return <AccessDeniedView sectionLabel="Documents Médicaux & Ordonnances" />;
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-5 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Éditeur d'Ordonnances, Certificats, Feuilles & Notes
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {permissions.canUploadImaging && activePatient && (
              <button
                type="button"
                onClick={() => setShowScannerModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-700"
              >
                <ScanLine className="h-3.5 w-3.5" />
                <span>Scanner document (Caméra)</span>
              </button>
            )}
            <button
              type="button"
              disabled={savingDoc}
              onClick={() => void handleSaveAndPrint()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>
                {savingDoc
                  ? 'Génération...'
                  : permissions.canCreateMedicalDocs
                  ? 'Enregistrer & Imprimer A4'
                  : 'Imprimer A4'}
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Patient</label>
            <select
              value={activePatient?.id || ''}
              onChange={(e) => setSelectedPatientId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              {patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fileNumber ? `${p.fileNumber} · ` : ''}{p.firstName} {p.lastName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Type de document</label>
            <select
              value={docType}
              onChange={(e) => handleSelectDocType(e.target.value as MedicalDocType)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              <option value="Ordonnance">Ordonnance Médicamenteuse</option>
              <option value="Certificat médical">Certificat médical</option>
              <option value="Feuille de soins">Feuille de Soins CNSS / CNOPS / AMO</option>
              <option value="Note d'honoraires">Note d'honoraires</option>
              <option value="Certificat de présence">Certificat de présence</option>
              <option value="Dispense">Dispense scolaire / professionnelle</option>
              <option value="Attestation de soins">Attestation de soins</option>
              <option value="Consentement éclairé">Consentement éclairé</option>
              <option value="Lettre confrère">Lettre d'adressage confrère</option>
            </select>
          </div>
        </div>

        {docType === 'Certificat médical' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Durée (Jours)</label>
              <input
                type="number"
                min={1}
                value={certDurationDays}
                onChange={(e) => {
                  const days = Math.max(1, Number(e.target.value) || 1);
                  setCertDurationDays(days);
                  setTitle(`Certificat médical (${certCategory}) · ${days} jour${days > 1 ? 's' : ''}`);
                  setBodyText(
                    `Je soussigné(e), Docteur en Chirurgie Dentaire, certifie après examen clinique que l'état bucco-dentaire du/de la patient(e) nécessite un repos / arrêt de ${days} jour(s) à compter de ce jour (Type : ${certCategory}).`
                  );
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Type</label>
              <select
                value={certCategory}
                onChange={(e) => {
                  const nextCat = e.target.value as 'Initial' | 'Prolongation';
                  setCertCategory(nextCat);
                  setTitle(`Certificat médical (${nextCat}) · ${certDurationDays} jour${certDurationDays > 1 ? 's' : ''}`);
                  setBodyText(
                    `Je soussigné(e), Docteur en Chirurgie Dentaire, certifie après examen clinique que l'état bucco-dentaire du/de la patient(e) nécessite un repos / arrêt de ${certDurationDays} jour(s) à compter de ce jour (Type : ${nextCat}).`
                  );
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5"
              >
                <option value="Initial">Initial</option>
                <option value="Prolongation">Prolongation</option>
              </select>
            </div>
          </div>
        )}

        {docType === "Note d'honoraires" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Montant (MAD)</label>
              <input
                type="number"
                min={0}
                value={feeNoteAmount}
                onChange={(e) => {
                  const amt = Math.max(0, Number(e.target.value) || 0);
                  setFeeNoteAmount(amt);
                  setTitle(`Note d'honoraires · ${amt.toLocaleString('fr-FR')} MAD (${feeNoteMethod})`);
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Moyen de paiement</label>
              <select
                value={feeNoteMethod}
                onChange={(e) => {
                  const method = e.target.value;
                  setFeeNoteMethod(method);
                  setTitle(`Note d'honoraires · ${feeNoteAmount.toLocaleString('fr-FR')} MAD (${method})`);
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5"
              >
                <option value="Espèce">Espèce</option>
                <option value="Virement bancaire">Virement bancaire</option>
                <option value="Carte bancaire">Carte bancaire</option>
                <option value="Chèque">Chèque</option>
              </select>
            </div>
          </div>
        )}

        <div className="text-xs">
          <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Titre du document</label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
          />
        </div>

        {docType === 'Ordonnance' ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Bibliothèque Stomatologique (Clic pour ajouter)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {STOMATOLOGY_MOLECULES.flatMap((cat) => cat.items).map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => addMolecule(item)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-sky-400 dark:hover:border-sky-500 hover:text-sky-700 dark:hover:text-sky-300"
                  >
                    + {item.molecule.split('(')[0].trim()}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              {prescriptions.map((line, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-800/40 p-2.5 text-xs items-center"
                >
                  <input
                    value={line.molecule}
                    onChange={(e) => {
                      const next = [...prescriptions];
                      next[idx] = { ...next[idx], molecule: e.target.value };
                      setPrescriptions(next);
                    }}
                    className="sm:col-span-4 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5 font-medium"
                  />
                  <input
                    value={line.dosage}
                    onChange={(e) => {
                      const next = [...prescriptions];
                      next[idx] = { ...next[idx], dosage: e.target.value };
                      setPrescriptions(next);
                    }}
                    className="sm:col-span-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5"
                  />
                  <input
                    value={line.frequency}
                    onChange={(e) => {
                      const next = [...prescriptions];
                      next[idx] = { ...next[idx], frequency: e.target.value };
                      setPrescriptions(next);
                    }}
                    className="sm:col-span-3 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5"
                  />
                  <input
                    value={line.duration}
                    onChange={(e) => {
                      const next = [...prescriptions];
                      next[idx] = { ...next[idx], duration: e.target.value };
                      setPrescriptions(next);
                    }}
                    className="sm:col-span-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-1.5"
                  />
                  <button
                    type="button"
                    onClick={() => setPrescriptions(prescriptions.filter((_, i) => i !== idx))}
                    className="sm:col-span-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 flex justify-center"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <textarea
            rows={7}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            placeholder="Contenu détaillé / actes figurant sur le document..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs leading-relaxed"
          />
        )}
      </div>

      {/* Saved & CSV Documents History — Full Column Display */}
      <div className="lg:col-span-7 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Historique des Documents Émis ({filteredDocuments.length} / {medicalDocuments.length})
          </h3>
          <div className="relative w-full sm:w-auto">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Patient, N° P, actes, médicaments..."
              className="w-full sm:w-56 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'ALL', label: `Tous (${docTypeCounts.ALL})` },
              { id: 'Certificat médical', label: `Certificats médicaux (${docTypeCounts['Certificat médical']})` },
              { id: 'Ordonnance', label: `Ordonnances (${docTypeCounts.Ordonnance})` },
              { id: 'Feuille de soins', label: `Feuilles de soins (${docTypeCounts['Feuille de soins']})` },
              { id: "Note d'honoraires", label: `Notes d'honoraires (${docTypeCounts["Note d'honoraires"]})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setHistoryCategory(tab.id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                historyCategory === tab.id
                  ? 'bg-sky-600 text-white'
                  : 'border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {filteredDocuments.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Aucun document ne correspond à ce filtre.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[680px] overflow-y-auto pr-1">
            {paginatedDocuments.map((d) => (
              <div key={d.id} className="py-3.5 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:text-sky-300">
                        {d.docType}
                      </span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        Le : {formatDateFR(d.date)}
                      </span>
                      {d.patientFileNumber && (
                        <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                          N° Patient : {d.patientFileNumber}
                        </span>
                      )}
                    </div>
                    <p className="font-semibold text-slate-900 dark:text-slate-100">{d.title}</p>
                    <p className="text-slate-500 dark:text-slate-400">
                      Patient :{' '}
                      <button
                        type="button"
                        onClick={() => openPatientFile(d.patientId)}
                        className="font-semibold text-sky-700 dark:text-sky-400 hover:underline"
                        title="Ouvrir le dossier patient 360°"
                      >
                        {resolveDocPatientName(d.patientId, d.patientName)}
                      </button>{' '}
                      · Praticien : <span className="text-slate-700 dark:text-slate-200">{d.practitionerName || '—'}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const pat = patients.find((p) => p.id === d.patientId);
                        const patInv = invoices
                          .filter((i) => i.patientId === d.patientId && i.status !== 'Annulée')
                          .sort((a, b) => (b.issueDate || '').localeCompare(a.issueDate || ''))[0];
                        setPrintableDoc({
                          kind:
                            d.docType === 'Ordonnance'
                              ? 'prescription'
                              : d.docType === 'Feuille de soins'
                              ? 'care-sheet'
                              : d.docType === "Note d'honoraires"
                              ? 'fee-note'
                              : 'certificate',
                          title: d.title,
                          subtitle:
                            d.docType === 'Certificat médical' && (d.certificateType || typeof d.durationDays === 'number')
                              ? `Type : ${d.certificateType || '—'}${typeof d.durationDays === 'number' ? ` · Durée : ${d.durationDays} jour(s)` : ''}`
                              : d.docType === 'Feuille de soins' && d.careSheetFund
                              ? `${d.careSheetFund}${d.careSheetExecutionType ? ` · ${d.careSheetExecutionType}` : ''}`
                              : undefined,
                          reference: d.patientFileNumber ? `P.${d.patientFileNumber}` : pat?.fileNumber,
                          date: d.date,
                          patientName: resolveDocPatientName(d.patientId, d.patientName),
                          patientCin: pat?.cin,
                          patientPhone: pat?.phone,
                          patientInsurance: pat ? `${pat.insuranceType} (${pat.coverageRate}%)` : undefined,
                          patientInsuranceNumber: pat?.insuranceNumber,
                          practitionerName: d.practitionerName || 'Praticien',
                          prescriptions: d.prescriptions,
                          bodyText: d.actsText || d.bodyText || d.medicationsText,
                          items:
                            d.docType === 'Feuille de soins' && !d.actsText && patInv
                              ? patInv.items.map((it) => ({
                                  label: it.actName,
                                  tooth: it.tooth,
                                  qty: it.quantity,
                                  unitPrice: it.unitPrice,
                                  total: it.total,
                                }))
                              : undefined,
                          totalAmount:
                            typeof d.amount === 'number'
                              ? d.amount
                              : d.docType === 'Feuille de soins' && patInv
                              ? patInv.totalAmount
                              : undefined,
                          paidAmount: d.docType === "Note d'honoraires" && typeof d.amount === 'number' ? d.amount : undefined,
                          paymentMethod: d.paymentMethod,
                        });
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                    >
                      Réimprimer
                    </button>
                    {actualRole === 'titulaire' && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditDocForm({
                              title: d.title || '',
                              bodyText: d.actsText || d.bodyText || d.medicationsText || '',
                              prescriptions: Array.isArray(d.prescriptions) ? d.prescriptions.map((p) => ({ ...p })) : [],
                            });
                            setEditingDoc(d);
                          }}
                          title="Modifier ce document"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Modifier</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteDocTarget(d)}
                          title="Supprimer ce document"
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Type-specific structured CSV metadata */}
                {d.docType === 'Certificat médical' && (typeof d.durationDays === 'number' || d.certificateType) && (
                  <div className="flex flex-wrap gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <span>
                      Durée (Jours) : <strong className="font-mono">{d.durationDays ?? '—'}</strong>
                    </span>
                    <span>
                      Type : <strong>{d.certificateType || '—'}</strong>
                    </span>
                  </div>
                )}

                {d.docType === 'Feuille de soins' && (
                  <div className="space-y-1 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-700 dark:text-slate-300">
                    <div className="flex flex-wrap gap-3">
                      <span>
                        Feuille de soins : <strong>{d.careSheetFund || '—'}</strong>
                      </span>
                      <span>
                        Type : <strong>{d.careSheetExecutionType || '—'}</strong>
                      </span>
                      <span>
                        Montant : <strong className="font-mono">{typeof d.amount === 'number' ? formatMAD(d.amount) : '—'}</strong>
                      </span>
                    </div>
                    {(d.actsText || d.bodyText) && (
                      <p className="whitespace-pre-line text-slate-600 dark:text-slate-400 border-t border-slate-200/70 dark:border-slate-700 pt-1">
                        Actes : {d.actsText || d.bodyText}
                      </p>
                    )}
                  </div>
                )}

                {d.docType === "Note d'honoraires" && (
                  <div className="space-y-1 rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-700 dark:text-slate-300">
                    <div className="flex flex-wrap gap-3">
                      <span>
                        Montant : <strong className="font-mono">{typeof d.amount === 'number' ? formatMAD(d.amount) : '—'}</strong>
                      </span>
                      <span>
                        Moyen de paiement : <strong>{d.paymentMethod || '—'}</strong>
                      </span>
                    </div>
                    {(d.actsText || d.bodyText) && (
                      <p className="whitespace-pre-line text-slate-600 dark:text-slate-400 border-t border-slate-200/70 dark:border-slate-700 pt-1">
                        Actes : {d.actsText || d.bodyText}
                      </p>
                    )}
                  </div>
                )}

                {d.docType === 'Ordonnance' && (d.medicationsText || (d.prescriptions && d.prescriptions.length > 0)) && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-[11px] text-slate-700 dark:text-slate-300 whitespace-pre-line">
                    <span className="font-semibold text-slate-800 dark:text-slate-200 block mb-0.5">Les médicaments :</span>
                    {d.medicationsText ||
                      d.prescriptions?.map((p, i) => `${i + 1}. ${p.molecule} (${p.dosage} · ${p.frequency} · ${p.duration})`).join('\n')}
                  </div>
                )}

                {(d.csvCreatedAt || d.csvCreatedBy || d.csvUpdatedAt || d.csvUpdatedBy) && (
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-400 dark:text-slate-500 font-mono">
                    {d.csvCreatedAt && <span>Créé le : {d.csvCreatedAt}</span>}
                    {d.csvCreatedBy && <span>Créé par : {d.csvCreatedBy}</span>}
                    {d.csvUpdatedAt && <span>Dernière MAJ le : {d.csvUpdatedAt}</span>}
                    {d.csvUpdatedBy && <span>MAJ par : {d.csvUpdatedBy}</span>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {totalDocPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 pt-3 text-xs">
            <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
              {(safeDocPage - 1) * DOC_PAGE_SIZE + 1}–{Math.min(safeDocPage * DOC_PAGE_SIZE, filteredDocuments.length)} sur {filteredDocuments.length} document(s)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safeDocPage <= 1}
                onClick={() => setDocPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Précédent</span>
              </button>
              <span className="px-2 font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                Page {safeDocPage} / {totalDocPages}
              </span>
              <button
                type="button"
                disabled={safeDocPage >= totalDocPages}
                onClick={() => setDocPage((p) => Math.min(totalDocPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
              >
                <span>Suivant</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {showScannerModal && activePatient && user && (
        <QuickImagingCaptureModal
          patient={activePatient}
          userUid={user.uid}
          initialMode="document"
          initialCategory="Ordonnance"
          onEnsurePatientExists={ensureCsvPatientSynced}
          onClose={() => setShowScannerModal(false)}
          onCaptured={(img) => {
            const activeName =
              activePatient.fullName ||
              `${activePatient.firstName || ''} ${activePatient.lastName || ''}`.trim();
            showToast(`Document "${img.title}" intégré dans le dossier de ${activeName}.`, 'success');
          }}
          onOpenImagingTab={() => openPatientFile(activePatient.id)}
          onLogActivity={(detail) => {
            const activeName =
              activePatient.fullName ||
              `${activePatient.firstName || ''} ${activePatient.lastName || ''}`.trim();
            void logActivity({
              category: 'clinique',
              title: `Document scanné : ${activeName}`,
              detail,
              section: 'documents',
              patientId: activePatient.id,
            });
          }}
          onToast={showToast}
        />
      )}

      {editingDoc && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Modifier le document ({editingDoc.docType})
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Patient : {resolveDocPatientName(editingDoc.patientId, editingDoc.patientName)} · {formatDateFR(editingDoc.date)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setEditingDoc(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editingDoc || actualRole !== 'titulaire' || savingDocEdit) return;
                const cleanTitle = editDocForm.title.trim().slice(0, 160);
                if (!cleanTitle) {
                  showToast('Veuillez saisir un titre pour le document.', 'error');
                  return;
                }
                setSavingDocEdit(true);
                try {
                  await saveRecord(
                    'medicalDocuments',
                    editingDoc.id,
                    {
                      title: cleanTitle,
                      bodyText: editDocForm.bodyText.trim().slice(0, 3000),
                      ...(editingDoc.docType === 'Ordonnance'
                        ? { prescriptions: editDocForm.prescriptions.slice(0, 20) }
                        : {}),
                    },
                    false
                  );
                  setEditingDoc(null);
                  showToast('Document médical mis à jour.', 'success');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Erreur lors de la modification du document.', 'error');
                } finally {
                  setSavingDocEdit(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Titre du document</label>
                <input
                  required
                  value={editDocForm.title}
                  onChange={(e) => setEditDocForm({ ...editDocForm, title: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>

              {editingDoc.docType === 'Ordonnance' && editDocForm.prescriptions.length > 0 && (
                <div className="space-y-2">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">Lignes de prescription</label>
                  {editDocForm.prescriptions.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40 p-2">
                      <input
                        value={line.molecule}
                        onChange={(e) => {
                          const next = [...editDocForm.prescriptions];
                          next[idx] = { ...next[idx], molecule: e.target.value };
                          setEditDocForm({ ...editDocForm, prescriptions: next });
                        }}
                        className="sm:col-span-4 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
                      />
                      <input
                        value={line.dosage}
                        onChange={(e) => {
                          const next = [...editDocForm.prescriptions];
                          next[idx] = { ...next[idx], dosage: e.target.value };
                          setEditDocForm({ ...editDocForm, prescriptions: next });
                        }}
                        className="sm:col-span-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
                      />
                      <input
                        value={line.frequency}
                        onChange={(e) => {
                          const next = [...editDocForm.prescriptions];
                          next[idx] = { ...next[idx], frequency: e.target.value };
                          setEditDocForm({ ...editDocForm, prescriptions: next });
                        }}
                        className="sm:col-span-3 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
                      />
                      <input
                        value={line.duration}
                        onChange={(e) => {
                          const next = [...editDocForm.prescriptions];
                          next[idx] = { ...next[idx], duration: e.target.value };
                          setEditDocForm({ ...editDocForm, prescriptions: next });
                        }}
                        className="sm:col-span-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setEditDocForm({
                            ...editDocForm,
                            prescriptions: editDocForm.prescriptions.filter((_, i) => i !== idx),
                          })
                        }
                        className="sm:col-span-1 flex justify-center items-center text-red-500 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Contenu / Observations
                </label>
                <textarea
                  rows={5}
                  value={editDocForm.bodyText}
                  onChange={(e) => setEditDocForm({ ...editDocForm, bodyText: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>

              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingDocEdit}
                  onClick={() => setEditingDoc(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingDocEdit}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingDocEdit ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(deleteDocTarget)}
        tone="danger"
        title="Supprimer ce document médical"
        message={
          deleteDocTarget
            ? `Voulez-vous supprimer « ${deleteDocTarget.title} » (${deleteDocTarget.docType}) pour ${resolveDocPatientName(deleteDocTarget.patientId, deleteDocTarget.patientName)} ?`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={deletingDoc}
        onCancel={() => setDeleteDocTarget(null)}
        onConfirm={async () => {
          if (!deleteDocTarget || actualRole !== 'titulaire' || deletingDoc) return;
          setDeletingDoc(true);
          try {
            await removeRecord('medicalDocuments', deleteDocTarget.id);
            setDeleteDocTarget(null);
            showToast('Document médical supprimé.', 'success');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Impossible de supprimer ce document.', 'error');
          } finally {
            setDeletingDoc(false);
          }
        }}
      />
    </div>
  );
};

// ============================================================================
// MODULE 8 : CAISSE JOURNALIÈRE & CHARGES ANALYTIQUES
// ============================================================================
export const CashExpensesView: React.FC = () => {
  const {
    user,
    activeRole,
    actualRole,
    staffProfile,
    payments,
    expenses,
    cashClosures,
    permissions,
    saveRecord,
    removeRecord,
    showToast,
  } = useClinic();
  const [tab, setTab] = useState<'cash' | 'expenses'>('cash');
  const today = todayISO();

  const todayCashIn = useMemo(
    () =>
      payments
        .filter((p) => p.date === today && p.method === 'Espèces')
        .reduce((s, p) => s + p.amount, 0),
    [payments, today]
  );

  const todayCashOut = useMemo(
    () =>
      expenses
        .filter((e) => e.date === today && e.paymentMethod === 'Espèces')
        .reduce((s, e) => s + e.amount, 0),
    [expenses, today]
  );

  const existingTodayClosure = useMemo(
    () => cashClosures.find((c) => c.date === today) || null,
    [cashClosures, today]
  );
  const previousClosure = useMemo(
    () => cashClosures.find((c) => c.date < today) || null,
    [cashClosures, today]
  );

  const [openingBalance, setOpeningBalance] = useState<number>(
    () => existingTodayClosure?.openingBalance ?? previousClosure?.countedBalance ?? 0
  );
  const [openingEdited, setOpeningEdited] = useState(false);
  const expectedBalance = openingBalance + todayCashIn - todayCashOut;
  const [countedBalance, setCountedBalance] = useState<number>(
    () => existingTodayClosure?.countedBalance ?? expectedBalance
  );
  const [countedEdited, setCountedEdited] = useState(false);
  const [closureNotes, setClosureNotes] = useState(() => existingTodayClosure?.notes || '');
  const [notesEdited, setNotesEdited] = useState(false);
  const [savingClosure, setSavingClosure] = useState(false);
  const [confirmClosureOpen, setConfirmClosureOpen] = useState(false);
  const [editingClosure, setEditingClosure] = useState<CashClosure | null>(null);
  const [editClosureForm, setEditClosureForm] = useState({
    countedBalance: 0,
    notes: '',
    locked: true,
  });
  const [savingEditClosure, setSavingEditClosure] = useState(false);
  const [deleteClosureTarget, setDeleteClosureTarget] = useState<CashClosure | null>(null);
  const [deletingClosure, setDeletingClosure] = useState(false);

  const [savingExpense, setSavingExpense] = useState(false);
  const [expSearch, setExpSearch] = useState('');
  const [expPage, setExpPage] = useState(1);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [editExpForm, setEditExpForm] = useState({
    date: today,
    category: 'Fournitures' as Expense['category'],
    expenseType: 'Dépense variable' as Expense['expenseType'],
    label: '',
    supplier: '',
    amount: 0,
    paymentMethod: 'Espèces' as Expense['paymentMethod'],
    receiptRef: '',
  });
  const [savingEditExpense, setSavingEditExpense] = useState(false);
  const [deleteExpenseTarget, setDeleteExpenseTarget] = useState<Expense | null>(null);
  const [deletingExpense, setDeletingExpense] = useState(false);
  const EXP_PAGE_SIZE = 50;

  useEffect(() => {
    if (!openingEdited) {
      setOpeningBalance(existingTodayClosure?.openingBalance ?? previousClosure?.countedBalance ?? 0);
    }
  }, [existingTodayClosure, previousClosure, openingEdited]);

  useEffect(() => {
    if (!countedEdited) {
      setCountedBalance(existingTodayClosure?.countedBalance ?? expectedBalance);
    }
  }, [existingTodayClosure, expectedBalance, countedEdited]);

  useEffect(() => {
    if (!notesEdited) {
      setClosureNotes(existingTodayClosure?.notes || '');
    }
  }, [existingTodayClosure, notesEdited]);

  const filteredExpenses = useMemo(() => {
    const q = expSearch.trim().toLowerCase();
    if (!q) return expenses;
    return expenses.filter((e) =>
      `${e.date} ${e.category} ${e.expenseType} ${e.rawType || ''} ${e.label} ${e.description || ''} ${e.supplier || ''} ${e.practitionerName || ''} ${e.enteredBy || ''} ${e.rawPaymentMethod || e.paymentMethod}`
        .toLowerCase()
        .includes(q)
    );
  }, [expenses, expSearch]);

  useEffect(() => {
    setExpPage(1);
  }, [expSearch]);

  const totalFilteredExpenses = useMemo(
    () => filteredExpenses.reduce((sum, item) => sum + Number(item.amount || 0), 0),
    [filteredExpenses]
  );

  const totalExpPages = Math.max(1, Math.ceil(filteredExpenses.length / EXP_PAGE_SIZE));
  const safeExpPage = Math.min(expPage, totalExpPages);
  const paginatedExpenses = useMemo(() => {
    const start = (safeExpPage - 1) * EXP_PAGE_SIZE;
    return filteredExpenses.slice(start, start + EXP_PAGE_SIZE);
  }, [filteredExpenses, safeExpPage]);

  const isClosureLockedForRole = Boolean(
    existingTodayClosure && !permissions.canManageExpensesAndClosures
  );

  const [expForm, setExpForm] = useState({
    date: today,
    category: 'Fournitures' as Expense['category'],
    expenseType: 'Dépense variable' as Expense['expenseType'],
    label: '',
    supplier: '',
    amount: 0,
    paymentMethod: 'Espèces' as Expense['paymentMethod'],
    receiptRef: '',
  });

  const handleCloseDay = (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || savingClosure) return;
    if (existingTodayClosure && !permissions.canManageExpensesAndClosures) {
      showToast('Clôture déjà verrouillée (modification réservée au Praticien Titulaire).', 'error');
      return;
    }
    setConfirmClosureOpen(true);
  };

  const executeCloseDay = async () => {
    if (!user || savingClosure) return;
    setSavingClosure(true);
    try {
      const safeCounted = Number(countedBalance) || 0;
      const safeNotes = closureNotes.trim().slice(0, 400);
      if (existingTodayClosure) {
        const discrepancy = safeCounted - existingTodayClosure.expectedBalance;
        await saveRecord(
          'cashClosures',
          existingTodayClosure.id,
          {
            countedBalance: safeCounted,
            discrepancy,
            notes: safeNotes,
            locked: true,
          },
          false
        );
      } else {
        const discrepancy = safeCounted - expectedBalance;
        await saveRecord(
          'cashClosures',
          `close_${today}`,
          {
            date: today,
            openingBalance: Number(openingBalance) || 0,
            cashInflows: todayCashIn,
            cashOutflows: todayCashOut,
            expectedBalance,
            countedBalance: safeCounted,
            discrepancy,
            notes: safeNotes,
            locked: true,
            closedByUid: user.uid,
            closedByName: (staffProfile?.displayName || 'Responsable').slice(0, 120),
          },
          true
        );
      }
      setOpeningEdited(false);
      setCountedEdited(false);
      setNotesEdited(false);
      setConfirmClosureOpen(false);
      showToast('Clôture journalière de caisse verrouillée.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la clôture de caisse.', 'error');
    } finally {
      setSavingClosure(false);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !expForm.label.trim() || savingExpense) return;
    const amt = Number(expForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Veuillez saisir un montant supérieur à 0 MAD.', 'error');
      return;
    }
    setSavingExpense(true);
    try {
      await saveRecord(
        'expenses',
        generateSafeId('exp'),
        {
          date: expForm.date,
          category: expForm.category,
          expenseType: expForm.expenseType,
          label: expForm.label.trim().slice(0, 180),
          supplier: expForm.supplier.trim().slice(0, 120),
          amount: amt,
          paymentMethod: expForm.paymentMethod,
          receiptRef: expForm.receiptRef.trim().slice(0, 80),
          createdBy: user.uid,
        },
        true
      );
      setExpForm({ ...expForm, label: '', supplier: '', amount: 0, receiptRef: '' });
      showToast('Charge enregistrée dans la comptabilité analytique.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'enregistrement de la charge.", 'error');
    } finally {
      setSavingExpense(false);
    }
  };

  if (!canAccessSection(activeRole, 'cash-expenses')) {
    return <AccessDeniedView sectionLabel="Caisse & Dépenses" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="flex sm:inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 max-w-full overflow-x-auto scrollbar-none">
          <button
            type="button"
            onClick={() => setTab('cash')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              tab === 'cash'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            Livre de Caisse & Clôture
          </button>
          {permissions.canManageExpensesAndClosures && (
            <button
              type="button"
              onClick={() => setTab('expenses')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                tab === 'expenses'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Charges Fixes & Dépenses ({expenses.length})
            </button>
          )}
        </div>
      </div>

      {tab === 'cash' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={handleCloseDay}
            className="lg:col-span-5 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Clôture Journalière des Espèces — {formatDateFR(today)}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1">Fond de caisse initial (MAD)</label>
                <input
                  type="number"
                  disabled={Boolean(existingTodayClosure)}
                  value={openingBalance}
                  onChange={(e) => {
                    setOpeningEdited(true);
                    setOpeningBalance(Number(e.target.value));
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-slate-600 dark:text-slate-300 mb-1">Solde compté en caisse (MAD)</label>
                <input
                  type="number"
                  disabled={isClosureLockedForRole}
                  value={countedBalance}
                  onChange={(e) => {
                    setCountedEdited(true);
                    setCountedBalance(Number(e.target.value));
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono font-semibold disabled:opacity-60"
                />
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3 space-y-1.5 tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-300">Entrées espèces du jour</span>
                <span className="font-mono text-emerald-700 dark:text-emerald-400 font-semibold">+ {formatMAD(todayCashIn)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 dark:text-slate-300">Sorties espèces du jour</span>
                <span className="font-mono text-red-700 dark:text-red-400 font-semibold">- {formatMAD(todayCashOut)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 dark:border-slate-700 pt-1.5 font-semibold text-slate-900 dark:text-slate-100">
                <span>Solde théorique attendu</span>
                <span className="font-mono">{formatMAD(expectedBalance)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-700 dark:text-slate-300">Écart constaté</span>
                <span
                  className={`font-mono font-bold ${
                    Number(countedBalance) - expectedBalance === 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {formatMAD(Number(countedBalance) - expectedBalance)}
                </span>
              </div>
            </div>

            <textarea
              rows={2}
              disabled={isClosureLockedForRole}
              placeholder="Justification éventuelle d'écart de caisse..."
              value={closureNotes}
              onChange={(e) => {
                setNotesEdited(true);
                setClosureNotes(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 disabled:opacity-60"
            />

            <button
              type="submit"
              disabled={isClosureLockedForRole || savingClosure}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#0B2239] dark:bg-sky-600 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-700 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>
                {savingClosure
                  ? 'Enregistrement...'
                  : isClosureLockedForRole
                  ? 'Caisse verrouillée (modification réservée au Titulaire)'
                  : existingTodayClosure
                  ? 'Mettre à jour la Clôture du Jour'
                  : 'Valider & Verrouiller la Caisse du Jour'}
              </span>
            </button>
          </form>

          <div className="lg:col-span-7 min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="border-b border-slate-200 dark:border-slate-800 px-4 sm:px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Historique des Clôtures</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium text-right">Attendu</th>
                    <th className="px-4 py-2.5 font-medium text-right">Compté</th>
                    <th className="px-4 py-2.5 font-medium text-right">Écart</th>
                    <th className="px-4 py-2.5 font-medium">Statut</th>
                    {actualRole === 'titulaire' && <th className="px-4 py-2.5 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cashClosures.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">{formatDateFR(c.date)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">{formatMAD(c.expectedBalance)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">{formatMAD(c.countedBalance)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">{formatMAD(c.discrepancy)}</td>
                      <td className="px-4 py-3 text-emerald-700 dark:text-emerald-400 font-medium whitespace-nowrap">
                        {c.locked ? 'Verrouillée' : 'Ouverte'} · {c.closedByName}
                      </td>
                      {actualRole === 'titulaire' && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditClosureForm({
                                  countedBalance: Number(c.countedBalance) || 0,
                                  notes: c.notes || '',
                                  locked: Boolean(c.locked),
                                });
                                setEditingClosure(c);
                              }}
                              title="Modifier / Déverrouiller la clôture"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                            >
                              <Pencil className="h-3 w-3" />
                              <span>Modifier</span>
                            </button>
                            {!c.locked && (
                              <button
                                type="button"
                                onClick={() => setDeleteClosureTarget(c)}
                                title="Supprimer cette clôture déverrouillée"
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <form
            onSubmit={handleAddExpense}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-8 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs"
          >
            <input
              type="date"
              required
              value={expForm.date}
              onChange={(e) => setExpForm({ ...expForm, date: e.target.value })}
              className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
            />
            <select
              value={expForm.expenseType}
              onChange={(e) =>
                setExpForm({ ...expForm, expenseType: e.target.value as Expense['expenseType'] })
              }
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              <option value="Charge fixe">Charge fixe</option>
              <option value="Dépense variable">Dépense variable</option>
            </select>
            <select
              value={expForm.category}
              onChange={(e) => setExpForm({ ...expForm, category: e.target.value as Expense['category'] })}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
            >
              {['Loyer', 'Salaires', 'Maintenance', 'Leasing', 'Fournitures', 'Laboratoire', 'Réparations', 'Électricité/Eau', 'Autre'].map(
                (c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                )
              )}
            </select>
            <input
              required
              placeholder="Libellé de la dépense"
              value={expForm.label}
              onChange={(e) => setExpForm({ ...expForm, label: e.target.value })}
              className="lg:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
            />
            <input
              placeholder="Fournisseur (optionnel)"
              value={expForm.supplier}
              onChange={(e) => setExpForm({ ...expForm, supplier: e.target.value })}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
            />
            <div className="flex gap-2">
              <select
                value={expForm.paymentMethod}
                onChange={(e) =>
                  setExpForm({ ...expForm, paymentMethod: e.target.value as Expense['paymentMethod'] })
                }
                aria-label="Mode de règlement"
                className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2 py-2"
              >
                <option value="Espèces">Espèces</option>
                <option value="Virement">Virement</option>
                <option value="Carte bancaire">Carte</option>
                <option value="Chèque">Chèque</option>
              </select>
              <input
                type="number"
                min={1}
                required
                placeholder="MAD"
                value={expForm.amount || ''}
                onChange={(e) => setExpForm({ ...expForm, amount: Number(e.target.value) })}
                className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-2.5 py-2 font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={savingExpense}
              className="rounded-lg bg-sky-600 px-3 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
            >
              {savingExpense ? 'Ajout...' : '+ Enregistrer'}
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="border-b border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Registre complet des Charges ({filteredExpenses.length} / {expenses.length}) · Total :{' '}
                <span className="font-mono text-red-700 dark:text-red-400">
                  {formatMAD(totalFilteredExpenses)}
                </span>
              </span>
              <div className="relative w-full sm:w-auto">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={expSearch}
                  onChange={(e) => setExpSearch(e.target.value)}
                  placeholder="Filtrer par libellé, type, fournisseur..."
                  className="w-full sm:w-60 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 pl-8 pr-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                    <th className="px-3 py-3 font-medium">Date</th>
                    <th className="px-3 py-3 font-medium text-right">Montant</th>
                    <th className="px-3 py-3 font-medium">Type</th>
                    <th className="px-3 py-3 font-medium">Description</th>
                    <th className="px-3 py-3 font-medium">Praticien</th>
                    <th className="px-3 py-3 font-medium">Saisi par</th>
                    <th className="px-3 py-3 font-medium">Moyen de paiement</th>
                    <th className="px-3 py-3 font-medium">Date de règlement</th>
                    <th className="px-3 py-3 font-medium text-center">Declaré</th>
                    {actualRole === 'titulaire' && <th className="px-3 py-3 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {paginatedExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={actualRole === 'titulaire' ? 10 : 9} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        Aucune charge correspondante.
                      </td>
                    </tr>
                  ) : (
                    paginatedExpenses.map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        <td className="px-3 py-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatDateFR(e.date)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                          {formatMAD(e.amount)}
                        </td>
                        <td className="px-3 py-3 font-medium text-slate-800 dark:text-slate-200">
                          {e.rawType || `${e.category} (${e.expenseType})`}
                        </td>
                        <td className="px-3 py-3 text-slate-900 dark:text-slate-100 whitespace-normal min-w-[200px]">
                          <span className="font-semibold">{e.description || e.label}</span>
                          {e.supplier ? (
                            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                              Fournisseur : {e.supplier}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 text-slate-700 dark:text-slate-300">
                          {e.practitionerName || '—'}
                        </td>
                        <td className="px-3 py-3 text-slate-600 dark:text-slate-400">
                          {e.enteredBy || '—'}
                        </td>
                        <td className="px-3 py-3 text-slate-700 dark:text-slate-300">
                          {e.rawPaymentMethod || e.paymentMethod}
                        </td>
                        <td className="px-3 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {e.settlementDate ? formatDateFR(e.settlementDate) : '—'}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              (e.declared || '').toLowerCase() === 'oui'
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {e.declared || '—'}
                          </span>
                        </td>
                        {actualRole === 'titulaire' && (
                          <td className="px-3 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditExpForm({
                                    date: e.date,
                                    category: e.category || 'Fournitures',
                                    expenseType: e.expenseType || 'Dépense variable',
                                    label: e.label || e.description || '',
                                    supplier: e.supplier || '',
                                    amount: Number(e.amount) || 0,
                                    paymentMethod: e.paymentMethod || 'Espèces',
                                    receiptRef: e.receiptRef || '',
                                  });
                                  setEditingExpense(e);
                                }}
                                title="Modifier cette dépense"
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                              >
                                <Pencil className="h-3 w-3" />
                                <span>Modifier</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteExpenseTarget(e)}
                                title="Supprimer cette dépense"
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {totalExpPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-4 py-2.5 text-xs">
                <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  {(safeExpPage - 1) * EXP_PAGE_SIZE + 1}–{Math.min(safeExpPage * EXP_PAGE_SIZE, filteredExpenses.length)} sur {filteredExpenses.length} charge(s)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safeExpPage <= 1}
                    onClick={() => setExpPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Précédent</span>
                  </button>
                  <span className="px-2 font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                    Page {safeExpPage} / {totalExpPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeExpPage >= totalExpPages}
                    onClick={() => setExpPage((p) => Math.min(totalExpPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
                  >
                    <span>Suivant</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={confirmClosureOpen}
        tone="primary"
        title="Confirmer la clôture journalière de caisse"
        message={`Confirmer et verrouiller la clôture de caisse pour le ${formatDateFR(today)} ?`}
        details={[
          `Solde théorique attendu : ${formatMAD(expectedBalance)}`,
          `Solde compté en caisse : ${formatMAD(Number(countedBalance) || 0)}`,
          `Écart constaté : ${formatMAD((Number(countedBalance) || 0) - expectedBalance)}`,
        ]}
        confirmLabel="Confirmer & Verrouiller"
        busy={savingClosure}
        onCancel={() => setConfirmClosureOpen(false)}
        onConfirm={executeCloseDay}
      />

      {editingClosure && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Modifier la Clôture ({formatDateFR(editingClosure.date)})
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setEditingClosure(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editingClosure || actualRole !== 'titulaire' || savingEditClosure) return;
                setSavingEditClosure(true);
                try {
                  const safeCounted = Number(editClosureForm.countedBalance) || 0;
                  const discrepancy = safeCounted - editingClosure.expectedBalance;
                  await saveRecord(
                    'cashClosures',
                    editingClosure.id,
                    {
                      countedBalance: safeCounted,
                      discrepancy,
                      notes: editClosureForm.notes.trim().slice(0, 400),
                      locked: editClosureForm.locked,
                    },
                    false
                  );
                  if (editingClosure.id === existingTodayClosure?.id) {
                    setOpeningEdited(false);
                    setCountedEdited(false);
                    setNotesEdited(false);
                  }
                  setEditingClosure(null);
                  showToast('Clôture mise à jour.', 'success');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Erreur lors de la modification de la clôture.', 'error');
                } finally {
                  setSavingEditClosure(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 flex justify-between">
                <span className="text-slate-600 dark:text-slate-300">Solde théorique attendu</span>
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {formatMAD(editingClosure.expectedBalance)}
                </strong>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Solde compté (MAD)</label>
                <input
                  type="number"
                  required
                  value={editClosureForm.countedBalance}
                  onChange={(e) => setEditClosureForm({ ...editClosureForm, countedBalance: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Observation / Justification</label>
                <textarea
                  rows={2}
                  value={editClosureForm.notes}
                  onChange={(e) => setEditClosureForm({ ...editClosureForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editClosureForm.locked}
                  onChange={(e) => setEditClosureForm({ ...editClosureForm, locked: e.target.checked })}
                  className="rounded border-slate-300 text-sky-600"
                />
                <span>Clôture verrouillée (décochez pour déverrouiller ou supprimer)</span>
              </label>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingEditClosure}
                  onClick={() => setEditingClosure(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEditClosure}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingEditClosure ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(deleteClosureTarget)}
        tone="danger"
        title="Supprimer cette clôture de caisse"
        message={
          deleteClosureTarget
            ? `Voulez-vous supprimer la clôture du ${formatDateFR(deleteClosureTarget.date)} (compté : ${formatMAD(deleteClosureTarget.countedBalance)}) ?`
            : ''
        }
        confirmLabel="Supprimer la clôture"
        busy={deletingClosure}
        onCancel={() => setDeleteClosureTarget(null)}
        onConfirm={async () => {
          if (!deleteClosureTarget || actualRole !== 'titulaire' || deletingClosure) return;
          setDeletingClosure(true);
          try {
            await removeRecord('cashClosures', deleteClosureTarget.id);
            setDeleteClosureTarget(null);
            showToast('Clôture supprimée.', 'success');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Impossible de supprimer cette clôture.', 'error');
          } finally {
            setDeletingClosure(false);
          }
        }}
      />

      {editingExpense && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Modifier la Dépense / Charge
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setEditingExpense(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editingExpense || actualRole !== 'titulaire' || savingEditExpense) return;
                const amt = Number(editExpForm.amount);
                if (!editExpForm.label.trim() || !Number.isFinite(amt) || amt <= 0) {
                  showToast('Veuillez saisir un libellé et un montant valide.', 'error');
                  return;
                }
                setSavingEditExpense(true);
                try {
                  await saveRecord(
                    'expenses',
                    editingExpense.id,
                    {
                      date: editExpForm.date,
                      category: editExpForm.category,
                      expenseType: editExpForm.expenseType,
                      label: editExpForm.label.trim().slice(0, 180),
                      supplier: editExpForm.supplier.trim().slice(0, 120),
                      amount: amt,
                      paymentMethod: editExpForm.paymentMethod,
                      receiptRef: editExpForm.receiptRef.trim().slice(0, 80),
                    },
                    false
                  );
                  setEditingExpense(null);
                  showToast('Dépense mise à jour.', 'success');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Erreur lors de la modification de la dépense.', 'error');
                } finally {
                  setSavingEditExpense(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="min-w-0">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={editExpForm.date}
                    onChange={(e) => setEditExpForm({ ...editExpForm, date: e.target.value })}
                    className="w-full min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Type</label>
                  <select
                    value={editExpForm.expenseType}
                    onChange={(e) => setEditExpForm({ ...editExpForm, expenseType: e.target.value as Expense['expenseType'] })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                  >
                    <option value="Charge fixe">Charge fixe</option>
                    <option value="Dépense variable">Dépense variable</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Catégorie</label>
                  <select
                    value={editExpForm.category}
                    onChange={(e) => setEditExpForm({ ...editExpForm, category: e.target.value as Expense['category'] })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                  >
                    {['Loyer', 'Salaires', 'Maintenance', 'Leasing', 'Fournitures', 'Laboratoire', 'Réparations', 'Électricité/Eau', 'Autre'].map(
                      (c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      )
                    )}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Libellé</label>
                <input
                  required
                  value={editExpForm.label}
                  onChange={(e) => setEditExpForm({ ...editExpForm, label: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Montant (MAD)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={editExpForm.amount}
                    onChange={(e) => setEditExpForm({ ...editExpForm, amount: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Mode de règlement</label>
                  <select
                    value={editExpForm.paymentMethod}
                    onChange={(e) => setEditExpForm({ ...editExpForm, paymentMethod: e.target.value as Expense['paymentMethod'] })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                  >
                    <option value="Espèces">Espèces</option>
                    <option value="Virement">Virement</option>
                    <option value="Carte bancaire">Carte bancaire</option>
                    <option value="Chèque">Chèque</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Fournisseur</label>
                  <input
                    value={editExpForm.supplier}
                    onChange={(e) => setEditExpForm({ ...editExpForm, supplier: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Réf. justificatif</label>
                <input
                  value={editExpForm.receiptRef}
                  onChange={(e) => setEditExpForm({ ...editExpForm, receiptRef: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono"
                />
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingEditExpense}
                  onClick={() => setEditingExpense(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEditExpense}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingEditExpense ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(deleteExpenseTarget)}
        tone="danger"
        title="Supprimer cette dépense"
        message={
          deleteExpenseTarget
            ? `Voulez-vous supprimer la charge « ${deleteExpenseTarget.description || deleteExpenseTarget.label} » (${formatMAD(deleteExpenseTarget.amount)}) du ${formatDateFR(deleteExpenseTarget.date)} ?`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={deletingExpense}
        onCancel={() => setDeleteExpenseTarget(null)}
        onConfirm={async () => {
          if (!deleteExpenseTarget || actualRole !== 'titulaire' || deletingExpense) return;
          setDeletingExpense(true);
          try {
            await removeRecord('expenses', deleteExpenseTarget.id);
            setDeleteExpenseTarget(null);
            showToast('Dépense supprimée.', 'success');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Impossible de supprimer cette dépense.', 'error');
          } finally {
            setDeletingExpense(false);
          }
        }}
      />
    </div>
  );
};

// ============================================================================
// MODULE 9 : GESTION SIMPLIFIÉE DU STOCK & CONSOMMABLES
// ============================================================================
export const InventoryView: React.FC = () => {
  const { user, activeRole, actualRole, inventory, stockMovements, saveRecord, removeRecord, showToast } = useClinic();
  const [showModal, setShowModal] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [savingItem, setSavingItem] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [deleteItemTarget, setDeleteItemTarget] = useState<InventoryItem | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [movementTarget, setMovementTarget] = useState<InventoryItem | null>(null);
  const [movementForm, setMovementForm] = useState({
    type: 'Entrée' as 'Entrée' | 'Sortie',
    quantity: 1,
    reason: 'Réception fournisseur',
  });
  const [savingMovement, setSavingMovement] = useState(false);
  const [deleteMovementTarget, setDeleteMovementTarget] = useState<StockMovement | null>(null);
  const [deletingMovement, setDeletingMovement] = useState(false);
  const [form, setForm] = useState({
    sku: '',
    name: '',
    category: 'Consommables' as InventoryItem['category'],
    unit: 'Boîtes',
    quantity: 10,
    minThreshold: 5,
    unitCost: 100,
    supplier: '',
    expiryDate: '',
  });

  const openCreateItemModal = () => {
    setEditingItem(null);
    setForm({
      sku: '',
      name: '',
      category: 'Consommables',
      unit: 'Boîtes',
      quantity: 10,
      minThreshold: 5,
      unitCost: 100,
      supplier: '',
      expiryDate: '',
    });
    setShowModal(true);
  };

  const openEditItemModal = (item: InventoryItem) => {
    setEditingItem(item);
    setForm({
      sku: item.sku,
      name: item.name,
      category: item.category,
      unit: item.unit,
      quantity: item.quantity,
      minThreshold: item.minThreshold,
      unitCost: item.unitCost,
      supplier: item.supplier || '',
      expiryDate: item.expiryDate || '',
    });
    setShowModal(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingItem) return;
    const safeSku = form.sku.trim().toUpperCase().slice(0, 40);
    const safeName = form.name.trim().slice(0, 150);
    const safeUnit = form.unit.trim().slice(0, 30) || 'Boîtes';
    if (!safeSku || !safeName) {
      showToast('Veuillez renseigner le code SKU et la désignation.', 'error');
      return;
    }
    setSavingItem(true);
    try {
      await saveRecord(
        'inventory',
        editingItem ? editingItem.id : generateSafeId('inv'),
        {
          sku: safeSku,
          name: safeName,
          category: form.category,
          unit: safeUnit,
          quantity: Math.max(0, Number(form.quantity) || 0),
          minThreshold: Math.max(0, Number(form.minThreshold) || 0),
          unitCost: Math.max(0, Number(form.unitCost) || 0),
          supplier: form.supplier.trim().slice(0, 120),
          expiryDate: form.expiryDate.trim().slice(0, 20),
        },
        !editingItem
      );
      setShowModal(false);
      setEditingItem(null);
      showToast(editingItem ? 'Article mis à jour.' : 'Article ajouté au stock.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'enregistrement de l'article.", 'error');
    } finally {
      setSavingItem(false);
    }
  };

  const adjustStock = async (
    item: InventoryItem,
    type: 'Entrée' | 'Sortie',
    delta: number,
    customReason?: string
  ) => {
    if (!user || busyItemId === item.id) return;
    const safeDelta = Math.max(1, Math.round(delta));
    if (type === 'Sortie' && item.quantity <= 0) {
      showToast(`Stock déjà épuisé pour ${item.name}.`, 'info');
      return;
    }
    setBusyItemId(item.id);
    try {
      const effectiveDelta = type === 'Sortie' ? Math.min(safeDelta, item.quantity) : safeDelta;
      const nextQty = Math.max(
        0,
        item.quantity + (type === 'Entrée' ? effectiveDelta : -effectiveDelta)
      );
      await saveRecord('inventory', item.id, { quantity: nextQty }, false);
      await saveRecord(
        'stockMovements',
        generateSafeId('mvt'),
        {
          itemId: item.id,
          itemName: item.name.slice(0, 150),
          type,
          quantity: effectiveDelta,
          reason: (customReason || (type === 'Entrée' ? 'Réception fournisseur' : 'Consommation fauteuil')).trim().slice(0, 200),
          date: todayISO(),
          createdBy: user.uid,
        },
        true
      );
      showToast(`Stock mis à jour (${type} ${effectiveDelta} ${item.unit}).`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors du mouvement de stock.', 'error');
    } finally {
      setBusyItemId(null);
    }
  };

  if (!canAccessSection(activeRole, 'inventory')) {
    return <AccessDeniedView sectionLabel="Stock & Consommables" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Stock & Consommables Dentaires</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Mouvements manuels d'entrée/sortie et alertes visuelles sous le seuil minimum de réapprovisionnement
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateItemModal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Nouvel Article</span>
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
              <th className="px-4 py-3 font-medium">Réf.</th>
              <th className="px-4 py-3 font-medium">Fourniture</th>
              <th className="px-4 py-3 font-medium">Catégorie</th>
              <th className="px-4 py-3 font-medium text-right">Stock actuel</th>
              <th className="px-4 py-3 font-medium text-right">Seuil alerte</th>
              <th className="px-4 py-3 font-medium">État</th>
              <th className="px-4 py-3 font-medium text-right">Mouvements & Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {inventory.map((item) => {
              const isLow = item.quantity <= item.minThreshold;
              return (
                <tr key={item.id} className={isLow ? 'bg-red-50/40 dark:bg-red-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}>
                  <td className="px-4 py-3 font-mono font-semibold text-slate-700 dark:text-slate-300">{item.sku}</td>
                  <td className="px-4 py-3 font-semibold text-slate-900 dark:text-slate-100">
                    {item.name}
                    {item.supplier && (
                      <span className="block text-[10px] font-normal text-slate-500 dark:text-slate-400">
                        Fournisseur : {item.supplier}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{item.category}</td>
                  <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {item.quantity} {item.unit}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {item.minThreshold}
                  </td>
                  <td className="px-4 py-3 font-semibold">
                    {isLow ? (
                      <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                        <AlertTriangle className="h-3.5 w-3.5" /> Commander
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">Nominal</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={busyItemId === item.id}
                      onClick={() => void adjustStock(item, 'Entrée', 1)}
                      className="rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-40"
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      disabled={item.quantity <= 0 || busyItemId === item.id}
                      onClick={() => void adjustStock(item, 'Sortie', 1)}
                      className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      -1
                    </button>
                    <button
                      type="button"
                      disabled={busyItemId === item.id}
                      onClick={() => {
                        setMovementForm({
                          type: 'Entrée',
                          quantity: 5,
                          reason: 'Réception commande fournisseur',
                        });
                        setMovementTarget(item);
                      }}
                      className="rounded border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 px-2 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-100 disabled:opacity-40"
                    >
                      Qté +/-
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditItemModal(item)}
                      title="Modifier cet article"
                      className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                    >
                      <Pencil className="h-3 w-3 shrink-0" />
                      <span>Modifier</span>
                    </button>
                    {actualRole === 'titulaire' && (
                      <button
                        type="button"
                        onClick={() => setDeleteItemTarget(item)}
                        aria-label="Supprimer cet article"
                        title="Supprimer cet article"
                        className="inline-flex items-center justify-center rounded border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
                      >
                        <Trash2 className="h-3 w-3" />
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
      </div>

      {stockMovements.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">Derniers Mouvements d'Inventaire</h3>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {stockMovements.slice(0, 12).map((m) => (
              <div key={m.id} className="py-2 flex items-center justify-between gap-2 text-slate-700 dark:text-slate-300">
                <span>
                  <strong className={m.type === 'Entrée' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>
                    {m.type}
                  </strong>{' '}
                  · {m.itemName} ({m.quantity}) — {m.reason}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">{formatDateFR(m.date)}</span>
                  {actualRole === 'titulaire' && (
                    <button
                      type="button"
                      onClick={() => setDeleteMovementTarget(m)}
                      title="Supprimer cette ligne du journal"
                      className="rounded border border-red-200 dark:border-red-900/60 p-1 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editingItem ? `Modifier l'Article (${editingItem.sku})` : 'Nouvel Article de Stock'}
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => {
                  setShowModal(false);
                  setEditingItem(null);
                }}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSaveItem} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <input
                  required
                  placeholder="Code SKU (ex: CONS-09)"
                  value={form.sku}
                  onChange={(e) => setForm({ ...form, sku: e.target.value })}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
                />
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value as InventoryItem['category'] })}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                >
                  {['Consommables', 'Désinfection', 'Résines & Composites', 'Ciments', 'Anesthésie', 'Implants & Chirurgie', 'Autre'].map(
                    (c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    )
                  )}
                </select>
              </div>
              <input
                required
                placeholder="Désignation de la fourniture"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Qté actuelle</label>
                  <input
                    type="number"
                    min={0}
                    value={form.quantity}
                    onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Seuil alerte</label>
                  <input
                    type="number"
                    min={0}
                    value={form.minThreshold}
                    onChange={(e) => setForm({ ...form, minThreshold: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Unité</label>
                  <input
                    placeholder="Boîtes"
                    value={form.unit}
                    onChange={(e) => setForm({ ...form, unit: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Coût unitaire (MAD)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.unitCost}
                    onChange={(e) => setForm({ ...form, unitCost: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Fournisseur</label>
                  <input
                    placeholder="Optionnel"
                    value={form.supplier}
                    onChange={(e) => setForm({ ...form, supplier: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                  />
                </div>
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingItem}
                  onClick={() => {
                    setShowModal(false);
                    setEditingItem(null);
                  }}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingItem}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingItem ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {movementTarget && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xl max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Mouvement de Stock · {movementTarget.name}
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setMovementTarget(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!movementTarget || savingMovement) return;
                setSavingMovement(true);
                try {
                  await adjustStock(
                    movementTarget,
                    movementForm.type,
                    movementForm.quantity,
                    movementForm.reason
                  );
                  setMovementTarget(null);
                } finally {
                  setSavingMovement(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={movementForm.type}
                  onChange={(e) =>
                    setMovementForm({
                      ...movementForm,
                      type: e.target.value as 'Entrée' | 'Sortie',
                      reason: e.target.value === 'Entrée' ? 'Réception commande fournisseur' : 'Consommation fauteuil',
                    })
                  }
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                >
                  <option value="Entrée">Entrée (+)</option>
                  <option value="Sortie">Sortie (-)</option>
                </select>
                <input
                  type="number"
                  min={1}
                  required
                  value={movementForm.quantity}
                  onChange={(e) => setMovementForm({ ...movementForm, quantity: Math.max(1, Number(e.target.value) || 1) })}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono"
                />
              </div>
              <input
                placeholder="Motif du mouvement"
                value={movementForm.reason}
                onChange={(e) => setMovementForm({ ...movementForm, reason: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
              />
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingMovement}
                  onClick={() => setMovementTarget(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingMovement}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingMovement ? 'Validation...' : 'Confirmer le mouvement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(deleteItemTarget)}
        tone="danger"
        title="Supprimer cet article du stock"
        message={
          deleteItemTarget
            ? `Supprimer définitivement « ${deleteItemTarget.name} » (${deleteItemTarget.sku}) du catalogue d'inventaire ?`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={deletingItem}
        onCancel={() => setDeleteItemTarget(null)}
        onConfirm={async () => {
          if (!deleteItemTarget || actualRole !== 'titulaire' || deletingItem) return;
          setDeletingItem(true);
          try {
            await removeRecord('inventory', deleteItemTarget.id);
            setDeleteItemTarget(null);
            showToast('Article supprimé du stock.', 'success');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Impossible de supprimer cet article.', 'error');
          } finally {
            setDeletingItem(false);
          }
        }}
      />

      <ConfirmActionModal
        open={Boolean(deleteMovementTarget)}
        tone="danger"
        title="Supprimer cette ligne de mouvement"
        message={
          deleteMovementTarget
            ? `Supprimer l'entrée du journal « ${deleteMovementTarget.type} · ${deleteMovementTarget.itemName} (${deleteMovementTarget.quantity}) » ?`
            : ''
        }
        confirmLabel="Supprimer"
        busy={deletingMovement}
        onCancel={() => setDeleteMovementTarget(null)}
        onConfirm={async () => {
          if (!deleteMovementTarget || actualRole !== 'titulaire' || deletingMovement) return;
          setDeletingMovement(true);
          try {
            await removeRecord('stockMovements', deleteMovementTarget.id);
            setDeleteMovementTarget(null);
            showToast('Mouvement supprimé du journal.', 'success');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Impossible de supprimer ce mouvement.', 'error');
          } finally {
            setDeletingMovement(false);
          }
        }}
      />
    </div>
  );
};

// ============================================================================
// ============================================================================
// ÉQUIPE, COMPTES UTILISATEURS (LOGIN / MOT DE PASSE) & RÔLES RBAC
// ============================================================================
export const StaffView: React.FC = () => {
  const {
    user,
    staffProfile,
    activeRole,
    actualRole,
    clinicSettings,
    staffList,
    createStaffAccount,
    setOwnPassword,
    saveRecord,
    removeRecord,
    showToast,
  } = useClinic();
  const chairOptions = useMemo(() => {
    const base = clinicSettings?.chairs?.length ? clinicSettings.chairs : ['Fauteuil 1', 'Fauteuil 2', 'Fauteuil 3'];
    return Array.from(new Set([...base, 'Accueil', 'Multi-fauteuils']));
  }, [clinicSettings]);

  const [accountForm, setAccountForm] = useState({
    login: '',
    password: '',
    displayName: '',
    role: 'collaborateur' as StaffRole,
    specialty: '',
    chairName: chairOptions[0] || 'Fauteuil 2',
  });
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdCredentials, setCreatedCredentials] = useState<{
    displayName: string;
    login: string;
    password: string;
    role: StaffRole;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  const [ownPassword, setOwnPasswordInput] = useState('');
  const [ownPasswordConfirm, setOwnPasswordConfirm] = useState('');
  const [showOwnPassword, setShowOwnPassword] = useState(false);
  const [savingOwnPassword, setSavingOwnPassword] = useState(false);
  const [ownPasswordError, setOwnPasswordError] = useState<string | null>(null);
  const [justLinkedPassword, setJustLinkedPassword] = useState(false);
  const [busyStaffId, setBusyStaffId] = useState<string | null>(null);
  const [pendingToggleActive, setPendingToggleActive] = useState<StaffMember | null>(null);
  const [pendingRoleChange, setPendingRoleChange] = useState<{ member: StaffMember; nextRole: StaffRole } | null>(null);
  const [deleteStaffTarget, setDeleteStaffTarget] = useState<StaffMember | null>(null);
  const [editingMember, setEditingMember] = useState<StaffMember | null>(null);
  const [editMemberForm, setEditMemberForm] = useState({
    displayName: '',
    specialty: '',
    chairName: '',
    role: 'collaborateur' as StaffRole,
  });
  const [savingEditMember, setSavingEditMember] = useState(false);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreatedCredentials(null);
    setCopiedCredentials(false);
    setCreatingAccount(true);
    try {
      const created = await createStaffAccount({
        login: accountForm.login,
        password: accountForm.password,
        displayName: accountForm.displayName,
        role: accountForm.role,
        specialty: accountForm.specialty,
        chairName: accountForm.chairName,
      });
      setCreatedCredentials({
        displayName: accountForm.displayName.trim(),
        login: created.login,
        password: accountForm.password,
        role: accountForm.role,
      });
      setAccountForm({
        login: '',
        password: '',
        displayName: '',
        role: 'collaborateur',
        specialty: '',
        chairName: chairOptions[0] || 'Fauteuil 2',
      });
      showToast(`Compte créé pour ${created.login}.`, 'success');
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : 'Erreur lors de la création du compte.'
      );
    } finally {
      setCreatingAccount(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!createdCredentials) return;
    const text = [
      `Accès — Gestion de cabinet dentaire Dr. Sara Bchi`,
      `Utilisateur : ${createdCredentials.displayName} (${ROLE_LABELS[createdCredentials.role]})`,
      `Identifiant (Login) : ${createdCredentials.login}`,
      `Mot de passe : ${createdCredentials.password}`,
      `Lien : ${typeof window !== 'undefined' ? window.location.origin : ''}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredentials(true);
      setTimeout(() => setCopiedCredentials(false), 2500);
    } catch {
      // Clipboard fallback unavailable
    }
  };

  const handleSaveOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setOwnPasswordError(null);
    if (ownPassword.length < 6) {
      setOwnPasswordError('Le mot de passe doit contenir au moins 6 caractères.');
      return;
    }
    if (ownPassword !== ownPasswordConfirm) {
      setOwnPasswordError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setSavingOwnPassword(true);
    try {
      await setOwnPassword(ownPassword);
      setJustLinkedPassword(true);
      setOwnPasswordInput('');
      setOwnPasswordConfirm('');
    } catch (err) {
      setOwnPasswordError(
        err instanceof Error ? err.message : 'Impossible de mettre à jour votre mot de passe.'
      );
    } finally {
      setSavingOwnPassword(false);
    }
  };

  const handleToggleStaffActive = async (memberId: string, uid: string, currentActive: boolean, displayName: string) => {
    if (actualRole !== 'titulaire' || busyStaffId === memberId) return;
    if (uid === user?.uid) {
      showToast('Vous ne pouvez pas suspendre votre propre compte Titulaire.', 'error');
      return;
    }
    setBusyStaffId(memberId);
    try {
      await saveRecord('staff', memberId, { active: !currentActive }, false);
      showToast(
        !currentActive ? `Accès réactivé pour ${displayName}.` : `Accès suspendu pour ${displayName}.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la modification du statut.', 'error');
    } finally {
      setBusyStaffId(null);
    }
  };

  const handleUpdateStaffRole = async (memberId: string, uid: string, nextRole: StaffRole, displayName: string) => {
    if (actualRole !== 'titulaire' || uid === user?.uid || busyStaffId === memberId) return;
    setBusyStaffId(memberId);
    try {
      await saveRecord('staff', memberId, { role: nextRole }, false);
      showToast(`Rôle mis à jour pour ${displayName} (${ROLE_LABELS[nextRole]}).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la mise à jour du rôle.', 'error');
    } finally {
      setBusyStaffId(null);
    }
  };

  const handleUpdateStaffChair = async (memberId: string, nextChair: string) => {
    if (actualRole !== 'titulaire' || busyStaffId === memberId) return;
    setBusyStaffId(memberId);
    try {
      await saveRecord('staff', memberId, { chairName: nextChair.slice(0, 60) }, false);
      showToast(`Fauteuil mis à jour (${nextChair}).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la mise à jour du fauteuil.', 'error');
    } finally {
      setBusyStaffId(null);
    }
  };

  const handleDeleteStaffMember = async (memberId: string, uid: string, displayName: string) => {
    if (actualRole !== 'titulaire' || uid === user?.uid || busyStaffId === memberId) return;
    setBusyStaffId(memberId);
    try {
      await removeRecord('staff', memberId);
      setDeleteStaffTarget(null);
      showToast(`Accès supprimé pour ${displayName}.`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la suppression du membre.', 'error');
    } finally {
      setBusyStaffId(null);
    }
  };

  const currentLoginLabel = formatStaffDisplayLogin({
    login: staffProfile?.login,
    email: user?.email || staffProfile?.email || '',
  });
  const hasPasswordLinked =
    justLinkedPassword ||
    Boolean(user?.providerData?.some((p) => p.providerId === 'password'));

  if (!canAccessSection(activeRole, 'staff')) {
    return <AccessDeniedView sectionLabel="Équipe & Accès" />;
  }

  return (
    <div className="space-y-5">
      {/* Création de compte avec Login et Mot de passe */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold text-sm text-slate-900 dark:text-slate-100">
            <UserPlus className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <span>Créer un accès utilisateur (Login &amp; Mot de passe)</span>
          </div>
        </div>

        <form onSubmit={handleCreateAccount} className="space-y-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Créez un identifiant personnel (ex : <code className="font-mono">dr.amine</code> ou{' '}
              <code className="font-mono">amina.accueil</code> ou une adresse email) et un mot de passe pour chaque membre du cabinet.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
              <input
                required
                placeholder="Nom complet (ex : Dr. Amine)"
                value={accountForm.displayName}
                onChange={(e) => setAccountForm({ ...accountForm, displayName: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
              <input
                required
                type="text"
                placeholder="Identifiant ou Email (ex : dr.amine)"
                value={accountForm.login}
                onChange={(e) => setAccountForm({ ...accountForm, login: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
              />
              <div className="relative flex items-center md:col-span-2 gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <input
                    required
                    minLength={6}
                    type={showCreatePassword ? 'text' : 'password'}
                    placeholder="Mot de passe (min. 6 car.)"
                    value={accountForm.password}
                    onChange={(e) => setAccountForm({ ...accountForm, password: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 pl-3 pr-10 py-2 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword((prev) => !prev)}
                    aria-label={showCreatePassword ? 'Masquer' : 'Afficher'}
                    className="min-h-[32px] min-w-[32px] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    {showCreatePassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAccountForm((prev) => ({
                      ...prev,
                      password: generateSecurePassword(10),
                    }));
                    setShowCreatePassword(true);
                  }}
                  title="Générer un mot de passe aléatoire"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Générer</span>
                </button>
              </div>
              <select
                value={accountForm.role}
                onChange={(e) => setAccountForm({ ...accountForm, role: e.target.value as StaffRole })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              >
                <option value="titulaire">Praticien Titulaire</option>
                <option value="collaborateur">Praticien Collaborateur</option>
                <option value="secretaire">Secrétaire / Accueil</option>
                <option value="assistant">Assistant(e) Dentaire</option>
              </select>
              <select
                value={accountForm.chairName}
                onChange={(e) => setAccountForm({ ...accountForm, chairName: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              >
                {chairOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                placeholder="Spécialité (optionnel, ex : Orthodontie, Endodontie)"
                value={accountForm.specialty}
                onChange={(e) => setAccountForm({ ...accountForm, specialty: e.target.value })}
                className="w-full sm:w-80 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2"
              />
              <button
                type="submit"
                disabled={creatingAccount}
                className="inline-flex items-center gap-2 rounded-lg bg-[#163B63] dark:bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500 disabled:opacity-60 transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>
                  {creatingAccount ? 'Création en cours...' : 'Créer le compte utilisateur'}
                </span>
              </button>
            </div>

            {createError && (
              <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-[11px] text-red-800 dark:text-red-200 leading-relaxed space-y-2">
                <p>{createError}</p>
                {createError.includes('console Firebase') && (
                  <a
                    href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 dark:bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-800 dark:hover:bg-red-500 transition-colors"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Activer Adresse e-mail/Mot de passe dans Firebase Console</span>
                  </a>
                )}
              </div>
            )}

            {createdCredentials && (
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-emerald-900 dark:text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      Compte prêt pour {createdCredentials.displayName} ({ROLE_LABELS[createdCredentials.role]})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyCredentials}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                    >
                      {copiedCredentials ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedCredentials ? 'Copié !' : 'Copier les identifiants'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreatedCredentials(null)}
                      aria-label="Fermer"
                      className="rounded-lg p-1 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-emerald-900 dark:text-emerald-100">
                  <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-1.5 border border-emerald-200/80 dark:border-emerald-800/70">
                    <span className="text-slate-500 dark:text-slate-400">Identifiant : </span>
                    <strong className="font-mono">{createdCredentials.login}</strong>
                  </div>
                  <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-1.5 border border-emerald-200/80 dark:border-emerald-800/70">
                    <span className="text-slate-500 dark:text-slate-400">Mot de passe : </span>
                    <strong className="font-mono">{createdCredentials.password}</strong>
                  </div>
                </div>
                <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                  Notez ou copiez ce mot de passe maintenant pour le remettre au collaborateur (il n'est jamais stocké en clair dans la base).
                </p>
              </div>
            )}
            </form>
      </div>

      {/* Mon accès par mot de passe (permet aussi au Titulaire connecté via Google de définir son mot de passe) */}
      <form
        onSubmit={handleSaveOwnPassword}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
            <KeyRound className="h-4 w-4 text-[#1598C7] dark:text-sky-400 shrink-0" />
            <span>
              {hasPasswordLinked
                ? 'Modifier mon mot de passe de connexion'
                : 'Définir un mot de passe pour mon compte'}
            </span>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Identifiant : <strong className="font-mono text-slate-800 dark:text-slate-200">{currentLoginLabel}</strong>
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
          <div className="relative">
            <input
              type={showOwnPassword ? 'text' : 'password'}
              minLength={6}
              required
              placeholder="Nouveau mot de passe (min. 6 car.)"
              value={ownPassword}
              onChange={(e) => setOwnPasswordInput(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 pl-3 pr-10 py-2"
            />
            <button
              type="button"
              onClick={() => setShowOwnPassword((prev) => !prev)}
              aria-label={showOwnPassword ? 'Masquer' : 'Afficher'}
              className="min-h-[32px] min-w-[32px] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              {showOwnPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <input
            type={showOwnPassword ? 'text' : 'password'}
            minLength={6}
            required
            placeholder="Confirmer le mot de passe"
            value={ownPasswordConfirm}
            onChange={(e) => setOwnPasswordConfirm(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
          />
          <button
            type="submit"
            disabled={savingOwnPassword}
            className="rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-4 py-2 font-semibold text-[#163B63] dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-60 transition-colors"
          >
            {savingOwnPassword
              ? 'Enregistrement...'
              : hasPasswordLinked
              ? 'Mettre à jour mon mot de passe'
              : 'Activer mon mot de passe'}
          </button>
        </div>
        {ownPasswordError && (
          <p className="text-[11px] text-red-600 dark:text-red-400">{ownPasswordError}</p>
        )}
      </form>

      {/* Tableau des Membres Actifs */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Membres du Cabinet ({staffList.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">Nom</th>
                <th className="px-4 py-3 font-medium">Identifiant / Email</th>
                <th className="px-4 py-3 font-medium">Rôle RBAC</th>
                <th className="px-4 py-3 font-medium">Spécialité &amp; Fauteuil</th>
                <th className="px-4 py-3 font-medium">Statut</th>
                {actualRole === 'titulaire' && <th className="px-4 py-3 font-medium text-right">Gestion</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {staffList.map((s) => {
                const displayLogin = formatStaffDisplayLogin(s);
                const isSelf = s.uid === user?.uid;
                return (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="px-4 py-3 font-semibold text-slate-900 dark:text-slate-100">
                      {s.displayName}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                          {displayLogin}
                        </span>
                        <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                          {s.inviteId === 'direct' ? 'Login/Mdp' : 'Google'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-medium text-sky-800 dark:text-sky-400">
                      {actualRole === 'titulaire' && !isSelf ? (
                        <select
                          aria-label={`Rôle de ${s.displayName}`}
                          disabled={busyStaffId === s.id}
                          value={s.role}
                          onChange={(e) => {
                            const nextRole = e.target.value as StaffRole;
                            if (nextRole !== s.role) {
                              setPendingRoleChange({ member: s, nextRole });
                            }
                          }}
                          className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-sky-800 dark:text-sky-300 disabled:opacity-60"
                        >
                          <option value="titulaire">Praticien Titulaire</option>
                          <option value="collaborateur">Praticien Collaborateur</option>
                          <option value="secretaire">Secrétaire / Accueil</option>
                          <option value="assistant">Assistant(e) Dentaire</option>
                        </select>
                      ) : (
                        ROLE_LABELS[s.role]
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{s.specialty || '—'}</span>
                        {actualRole === 'titulaire' ? (
                          <select
                            disabled={busyStaffId === s.id}
                            value={s.chairName || chairOptions[0]}
                            onChange={(e) => void handleUpdateStaffChair(s.id, e.target.value)}
                            className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200 disabled:opacity-60"
                          >
                            {Array.from(new Set([...chairOptions, ...(s.chairName ? [s.chairName] : [])])).map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span>· {s.chairName || '—'}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-medium">
                      <span className={s.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}>
                        {s.active ? 'Actif' : 'Suspendu'}
                      </span>
                    </td>
                    {actualRole === 'titulaire' && (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyStaffId === s.id}
                            onClick={() => {
                              setEditMemberForm({
                                displayName: s.displayName || '',
                                specialty: s.specialty || '',
                                chairName: s.chairName || chairOptions[0] || 'Fauteuil 1',
                                role: s.role,
                              });
                              setEditingMember(s);
                            }}
                            title="Modifier ce membre"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Modifier</span>
                          </button>
                          {!isSelf ? (
                            <>
                              <button
                                type="button"
                                disabled={busyStaffId === s.id}
                                onClick={() => setPendingToggleActive(s)}
                                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-60 ${
                                  s.active
                                    ? 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100'
                                    : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100'
                                }`}
                              >
                                {s.active ? 'Suspendre' : 'Réactiver'}
                              </button>
                              <button
                                type="button"
                                disabled={busyStaffId === s.id}
                                onClick={() => setDeleteStaffTarget(s)}
                                title="Supprimer l'accès"
                                className="rounded-lg border border-red-200 dark:border-red-900/60 p-1 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 disabled:opacity-60"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400 ml-1">Titulaire principal</span>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {editingMember && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 p-3 sm:p-4 pt-safe pb-safe overflow-y-auto">
          <div className="my-auto w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Modifier le profil équipe
              </h3>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setEditingMember(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editingMember || actualRole !== 'titulaire' || savingEditMember) return;
                const cleanName = editMemberForm.displayName.trim().slice(0, 120);
                if (!cleanName) {
                  showToast('Veuillez saisir le nom complet.', 'error');
                  return;
                }
                setSavingEditMember(true);
                try {
                  const isEditingSelf = editingMember.uid === user?.uid;
                  await saveRecord(
                    'staff',
                    editingMember.id,
                    {
                      displayName: cleanName,
                      specialty: editMemberForm.specialty.trim().slice(0, 100),
                      chairName: editMemberForm.chairName.trim().slice(0, 60),
                      ...(!isEditingSelf ? { role: editMemberForm.role } : {}),
                    },
                    false
                  );
                  setEditingMember(null);
                  showToast('Profil membre mis à jour.', 'success');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Erreur lors de la modification du profil.', 'error');
                } finally {
                  setSavingEditMember(false);
                }
              }}
              className="mt-4 space-y-3 text-xs"
            >
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Nom complet</label>
                <input
                  required
                  value={editMemberForm.displayName}
                  onChange={(e) => setEditMemberForm({ ...editMemberForm, displayName: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Spécialité</label>
                <input
                  value={editMemberForm.specialty}
                  onChange={(e) => setEditMemberForm({ ...editMemberForm, specialty: e.target.value })}
                  placeholder="Ex : Orthodontie, Endodontie..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Fauteuil affecté</label>
                  <select
                    value={editMemberForm.chairName}
                    onChange={(e) => setEditMemberForm({ ...editMemberForm, chairName: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                  >
                    {Array.from(new Set([...chairOptions, ...(editMemberForm.chairName ? [editMemberForm.chairName] : [])])).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                {editingMember.uid !== user?.uid && (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">Rôle RBAC</label>
                    <select
                      value={editMemberForm.role}
                      onChange={(e) => setEditMemberForm({ ...editMemberForm, role: e.target.value as StaffRole })}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2"
                    >
                      <option value="titulaire">Praticien Titulaire</option>
                      <option value="collaborateur">Praticien Collaborateur</option>
                      <option value="secretaire">Secrétaire / Accueil</option>
                      <option value="assistant">Assistant(e) Dentaire</option>
                    </select>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap-reverse sm:flex-nowrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  disabled={savingEditMember}
                  onClick={() => setEditingMember(null)}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEditMember}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingEditMember ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionModal
        open={Boolean(pendingRoleChange)}
        tone="warning"
        title="Confirmer le changement de rôle"
        message={
          pendingRoleChange
            ? `Modifier le rôle de ${pendingRoleChange.member.displayName} de « ${ROLE_LABELS[pendingRoleChange.member.role]} » vers « ${ROLE_LABELS[pendingRoleChange.nextRole]} » ?`
            : ''
        }
        confirmLabel="Confirmer le rôle"
        busy={Boolean(pendingRoleChange && busyStaffId === pendingRoleChange.member.id)}
        onCancel={() => setPendingRoleChange(null)}
        onConfirm={async () => {
          if (!pendingRoleChange) return;
          const { member, nextRole } = pendingRoleChange;
          setPendingRoleChange(null);
          await handleUpdateStaffRole(member.id, member.uid, nextRole, member.displayName);
        }}
      />

      <ConfirmActionModal
        open={Boolean(pendingToggleActive)}
        tone={pendingToggleActive?.active ? 'warning' : 'primary'}
        title={pendingToggleActive?.active ? "Suspendre l'accès utilisateur" : "Réactiver l'accès utilisateur"}
        message={
          pendingToggleActive
            ? pendingToggleActive.active
              ? `Confirmer la suspension immédiate du compte de ${pendingToggleActive.displayName} ?`
              : `Confirmer la réactivation du compte de ${pendingToggleActive.displayName} ?`
            : ''
        }
        confirmLabel={pendingToggleActive?.active ? 'Confirmer la suspension' : 'Confirmer la réactivation'}
        busy={Boolean(pendingToggleActive && busyStaffId === pendingToggleActive.id)}
        onCancel={() => setPendingToggleActive(null)}
        onConfirm={async () => {
          if (!pendingToggleActive) return;
          const target = pendingToggleActive;
          setPendingToggleActive(null);
          await handleToggleStaffActive(target.id, target.uid, target.active, target.displayName);
        }}
      />

      <ConfirmActionModal
        open={Boolean(deleteStaffTarget)}
        tone="danger"
        title="Supprimer l'accès utilisateur"
        message={
          deleteStaffTarget
            ? `Êtes-vous sûr de vouloir supprimer définitivement le profil de ${deleteStaffTarget.displayName} (${formatStaffDisplayLogin(deleteStaffTarget)}) ?`
            : ''
        }
        confirmLabel="Supprimer définitivement"
        busy={Boolean(deleteStaffTarget && busyStaffId === deleteStaffTarget.id)}
        onCancel={() => setDeleteStaffTarget(null)}
        onConfirm={async () => {
          if (!deleteStaffTarget) return;
          await handleDeleteStaffMember(deleteStaffTarget.id, deleteStaffTarget.uid, deleteStaffTarget.displayName);
        }}
      />
    </div>
  );
};

// ============================================================================
// RAPPORTS & INDICATEURS DIRECTIONNELS (KPIs)
// ============================================================================
export { ReportsView } from './ReportsView';

// ============================================================================
// PARAMÈTRES DU CABINET
// ============================================================================
export const SettingsView: React.FC = () => {
  const {
    activeRole,
    clinicSettings,
    patients,
    appointments,
    recalls,
    saveRecord,
    runDueSmsReminders,
    refreshGatewayCapabilities,
    checkServerConnection,
    logActivity,
    showToast,
  } = useClinic();
  const initialSms = resolveSmsReminderSettings(clinicSettings);
  const { isFullscreen, isNativeFullscreen, isExpanded, toggleFullscreen, toggleExpanded } =
    useFullscreen();
  const [activeTab, setActiveTab] = useState<'general' | 'messagerie' | 'diagnostics'>('general');
  const [sendingNow, setSendingNow] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [sendingWhatsAppTest, setSendingWhatsAppTest] = useState(false);
  const [verifyingGateways, setVerifyingGateways] = useState(false);
  const [savingWhatsAppConfig, setSavingWhatsAppConfig] = useState(false);
  const [clearingWhatsAppConfig, setClearingWhatsAppConfig] = useState(false);
  const [metaTokenInput, setMetaTokenInput] = useState('');
  const [showMetaToken, setShowMetaToken] = useState(false);
  const [gatewayVerifyReport, setGatewayVerifyReport] =
    useState<GatewayVerificationReport | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [checkingDiagnostics, setCheckingDiagnostics] = useState(false);
  const [systemHealth, setSystemHealth] = useState<SystemHealthReport | null>(null);
  const [backendLatencyMs, setBackendLatencyMs] = useState<number | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [deploymentStatus, setDeploymentStatus] = useState<DeploymentStatusReport | null>(null);
  const [mobileDiagnostics, setMobileDiagnostics] = useState<MobileRuntimeDiagnostics>(() =>
    getMobileRuntimeDiagnostics()
  );
  const [webhookDiagnostics, setWebhookDiagnostics] =
    useState<WebhookDiagnosticsResponse | null>(null);
  const [webhookChannel, setWebhookChannel] = useState<'whatsapp' | 'sms' | 'twilio'>('whatsapp');
  const [webhookTargetUrl, setWebhookTargetUrl] = useState<string>('/api/whatsapp/webhook');
  const [webhookTestMode, setWebhookTestMode] = useState<'get_challenge' | 'post_sample'>(
    'get_challenge'
  );
  const [webhookVerifyTokenInput, setWebhookVerifyTokenInput] = useState<string>('');
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [refreshingWebhookLog, setRefreshingWebhookLog] = useState(false);
  const [clearingWebhookLog, setClearingWebhookLog] = useState(false);
  const [webhookLogFilter, setWebhookLogFilter] = useState<'all' | 'whatsapp' | 'sms' | 'twilio'>('all');
  const [liveWebhookPolling, setLiveWebhookPolling] = useState(true);
  const [webhookTestResult, setWebhookTestResult] = useState<WebhookTestResult | null>(null);
  const [firestoreCheck, setFirestoreCheck] = useState<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  } | null>(null);
  const [customApiBaseInput, setCustomApiBaseInput] = useState<string>(() => getConfiguredApiBaseUrl());
  const [runtimeIndependence, setRuntimeIndependence] = useState(() =>
    getRuntimeIndependenceInfo()
  );
  const [testPatientId, setTestPatientId] = useState<string>('');
  const [testPhone, setTestPhone] = useState<string>(clinicSettings?.phone || '+212603710593');
  const [testPhoneEdited, setTestPhoneEdited] = useState(false);
  const [testResult, setTestResult] = useState<{
    channel: 'SMS' | 'WhatsApp' | 'Appel';
    phone: string;
    patientName: string;
    message: string;
    sentAt: string;
    segments: number;
    mode: string;
    delivered: boolean;
    providerId?: string | null;
    waUrl?: string | null;
    smsUri?: string | null;
    telUri?: string | null;
    detail?: string;
  } | null>(null);
  const [form, setForm] = useState({
    clinicName: clinicSettings?.clinicName || 'Cabinet Dentaire Dr. Sara Bchi',
    subtitle: clinicSettings?.subtitle || 'Chirurgien - Dentiste',
    address: clinicSettings?.address || '',
    phone: clinicSettings?.phone || '+212603710593',
    email: clinicSettings?.email || '',
    ice: clinicSettings?.ice || '',
    ifNumber: clinicSettings?.ifNumber || '',
    patente: clinicSettings?.patente || '',
    inpe: clinicSettings?.inpe || '',
    chairsText: (clinicSettings?.chairs || ['Fauteuil 1', 'Fauteuil 2', 'Fauteuil 3']).join(', '),
    start: clinicSettings?.workingHours?.start || '09:00',
    lunchStart: clinicSettings?.workingHours?.lunchStart || '13:00',
    lunchEnd: clinicSettings?.workingHours?.lunchEnd || '15:00',
    end: clinicSettings?.workingHours?.end || '18:00',
    saturdayStart: clinicSettings?.workingHours?.saturdayStart || '09:00',
    saturdayEnd: clinicSettings?.workingHours?.saturdayEnd || '13:00',
    smsEnabled: initialSms.enabled,
    smsHoursBefore: initialSms.hoursBefore,
    smsTemplate: initialSms.template,
    whatsappPhoneNumberId: initialSms.whatsappPhoneNumberId || '',
    whatsappGraphVersion: initialSms.whatsappGraphVersion || 'v25.0',
    whatsappTemplateMode: initialSms.whatsappTemplateMode || 'text',
    whatsappTemplateName: initialSms.whatsappTemplateName || '',
    whatsappTemplateLang: initialSms.whatsappTemplateLang || 'fr',
    whatsappTemplateNoParams: Boolean(initialSms.whatsappTemplateNoParams),
  });

  useEffect(() => {
    if (!clinicSettings) return;
    const resolvedSms = resolveSmsReminderSettings(clinicSettings);
    setForm({
      clinicName: clinicSettings.clinicName || 'Cabinet Dentaire Dr. Sara Bchi',
      subtitle: clinicSettings.subtitle || 'Chirurgien - Dentiste',
      address: clinicSettings.address || '',
      phone: clinicSettings.phone || '+212603710593',
      email: clinicSettings.email || '',
      ice: clinicSettings.ice || '',
      ifNumber: clinicSettings.ifNumber || '',
      patente: clinicSettings.patente || '',
      inpe: clinicSettings.inpe || '',
      chairsText: (clinicSettings.chairs || ['Fauteuil 1', 'Fauteuil 2', 'Fauteuil 3']).join(', '),
      start: clinicSettings.workingHours?.start || '09:00',
      lunchStart: clinicSettings.workingHours?.lunchStart || '13:00',
      lunchEnd: clinicSettings.workingHours?.lunchEnd || '15:00',
      end: clinicSettings.workingHours?.end || '18:00',
      saturdayStart: clinicSettings.workingHours?.saturdayStart || '09:00',
      saturdayEnd: clinicSettings.workingHours?.saturdayEnd || '13:00',
      smsEnabled: resolvedSms.enabled,
      smsHoursBefore: resolvedSms.hoursBefore,
      smsTemplate: resolvedSms.template,
      whatsappPhoneNumberId: resolvedSms.whatsappPhoneNumberId || '',
      whatsappGraphVersion: resolvedSms.whatsappGraphVersion || 'v25.0',
      whatsappTemplateMode: resolvedSms.whatsappTemplateMode || 'text',
      whatsappTemplateName: resolvedSms.whatsappTemplateName || '',
      whatsappTemplateLang: resolvedSms.whatsappTemplateLang || 'fr',
      whatsappTemplateNoParams: Boolean(resolvedSms.whatsappTemplateNoParams),
    });
  }, [clinicSettings]);

  useEffect(() => {
    const serverPhoneId = systemHealth?.whatsappGateway?.phoneNumberId || '';
    if (!serverPhoneId) return;
    setForm((prev) =>
      prev.whatsappPhoneNumberId ? prev : { ...prev, whatsappPhoneNumberId: serverPhoneId }
    );
  }, [systemHealth?.whatsappGateway?.phoneNumberId]);

  useEffect(() => {
    if (!clinicSettings?.phone || testPatientId || testPhoneEdited) return;
    setTestPhone(clinicSettings.phone);
  }, [clinicSettings?.phone, testPatientId, testPhoneEdited]);

  const phoneIdLooksLikePhoneNumber = useMemo(() => {
    const val = form.whatsappPhoneNumberId.trim();
    if (!val) return false;
    return (
      val.startsWith('+') ||
      val.startsWith('00') ||
      !/^\d+$/.test(val) ||
      /^(0[567]\d{8}|212[5-9]\d{8})$/.test(val)
    );
  }, [form.whatsappPhoneNumberId]);

  const dueSmsAppointments = useMemo(() => {
    const now = new Date();
    const hours = Math.max(1, Math.min(72, Number(form.smsHoursBefore) || 24));
    return appointments.filter((apt) => {
      if (!isAppointmentDueForSmsReminder(apt, hours, now)) return false;
      return !recalls.some(
        (r) => r.channel === 'SMS' && (r.notes || '').includes(`[RDV:${apt.id}]`)
      );
    });
  }, [appointments, recalls, form.smsHoursBefore]);

  const selectedTestPatient = useMemo(
    () => patients.find((p) => p.id === testPatientId) || null,
    [patients, testPatientId]
  );

  const selectedTestPatientName = selectedTestPatient
    ? selectedTestPatient.fullName ||
      `${selectedTestPatient.firstName || ''} ${selectedTestPatient.lastName || ''}`.trim()
    : '';

  const smsPreview = useMemo(
    () =>
      formatSmsReminderMessage(
        form.smsTemplate,
        {
          patientName: selectedTestPatientName || 'Kenza El Fassi',
          date: todayISO(),
          startTime: '10:30',
          actType: 'Consultation de contrôle',
          practitionerName: 'Dr. Sara Bchi',
        },
        {
          ...(clinicSettings || {
            id: 'clinic',
            clinicName: form.clinicName,
            currency: 'MAD',
            chairs: ['Fauteuil 1'],
            invoiceCounter: 0,
            quoteCounter: 0,
            receiptCounter: 0,
          }),
          clinicName: form.clinicName || 'Cabinet Dentaire Dr. Sara Bchi',
          phone: form.phone || '+212603710593',
        }
      ),
    [form.smsTemplate, form.clinicName, form.phone, clinicSettings, selectedTestPatientName]
  );

  const smsSegmentCount = Math.max(1, Math.ceil(smsPreview.length / 160));

  const runFullDiagnostics = async (silent = false) => {
    setCheckingDiagnostics(true);
    try {
      const [healthRes, fsRes, deployRes, whDiag] = await Promise.all([
        fetchSystemHealthWithLatency(),
        checkServerConnection(),
        fetchDeploymentStatus(),
        fetchWebhookDiagnostics(webhookLogFilter === 'all' ? undefined : webhookLogFilter),
      ]);
      setSystemHealth(healthRes.health);
      setBackendLatencyMs(healthRes.latencyMs);
      setBackendError(healthRes.error || null);
      setFirestoreCheck(fsRes);
      if (deployRes) setDeploymentStatus(deployRes);
      if (whDiag) setWebhookDiagnostics(whDiag);
      setMobileDiagnostics(getMobileRuntimeDiagnostics());
      void refreshGatewayCapabilities();

      if (!silent) {
        if (healthRes.health?.ok && fsRes.ok) {
          showToast(
            `API Backend ${healthRes.latencyMs} ms · Firestore ${fsRes.latencyMs} ms`,
            'success'
          );
        } else {
          showToast(
            healthRes.error ||
              fsRes.error ||
              'Diagnostic terminé : consultez les détails réseau ci-dessous.',
            'info'
          );
        }
      }
    } finally {
      setCheckingDiagnostics(false);
    }
  };

  const handleRefreshWebhookLog = async (filterOverride?: 'all' | 'whatsapp' | 'sms' | 'twilio') => {
    const activeFilter = filterOverride ?? webhookLogFilter;
    setRefreshingWebhookLog(true);
    try {
      const whDiag = await fetchWebhookDiagnostics(
        activeFilter === 'all' ? undefined : activeFilter
      );
      if (whDiag) {
        setWebhookDiagnostics(whDiag);
      } else {
        showToast('Impossible de charger le journal webhook serveur.', 'error');
      }
    } finally {
      setRefreshingWebhookLog(false);
    }
  };

  const handleClearWebhookLogs = async () => {
    if (clearingWebhookLog) return;
    setClearingWebhookLog(true);
    try {
      const cleared = await clearWebhookDiagnostics();
      if (!cleared) {
        showToast('Impossible de vider le journal webhook.', 'error');
        return;
      }
      setWebhookDiagnostics((prev) =>
        prev ? { ...prev, totalCaptured: 0, recentEvents: [] } : prev
      );
      showToast('Journal webhook vidé.', 'success');
    } finally {
      setClearingWebhookLog(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'diagnostics' || !liveWebhookPolling) return;
    const channelArg = webhookLogFilter === 'all' ? undefined : webhookLogFilter;
    const timer = window.setInterval(() => {
      void fetchWebhookDiagnostics(channelArg).then((wh) => {
        if (wh) setWebhookDiagnostics(wh);
      });
    }, 2500);
    return () => {
      window.clearInterval(timer);
    };
  }, [activeTab, liveWebhookPolling, webhookLogFilter]);

  const handleManualWebhookTest = async () => {
    if (testingWebhook) return;
    const cleanedUrl = webhookTargetUrl.trim();
    if (!cleanedUrl) {
      showToast('Veuillez saisir une URL ou un chemin /api/... à tester.', 'error');
      return;
    }
    setTestingWebhook(true);
    try {
      const result = await testWebhookEndpoint({
        targetUrl: cleanedUrl,
        channel: webhookChannel,
        mode: webhookTestMode,
        verifyTokenOverride: webhookVerifyTokenInput.trim() || undefined,
      });
      if (!result) {
        showToast('Session authentifiée requise pour exécuter le test webhook.', 'error');
        return;
      }
      setWebhookTestResult(result);
      if (result.recentEvents) {
        setWebhookDiagnostics((prev) =>
          prev
            ? { ...prev, recentEvents: result.recentEvents || prev.recentEvents }
            : prev
        );
      } else {
        void fetchWebhookDiagnostics().then((wh) => {
          if (wh) setWebhookDiagnostics(wh);
        });
      }
      if (result.ok) {
        showToast(
          `Webhook joignable (HTTP ${result.status} · ${result.latencyMs} ms).`,
          'success'
        );
      } else if (result.redirectedToAuth) {
        showToast(
          "L'URL privée ais-dev-... redirige vers Google Auth : testez /api/whatsapp/webhook direct ou l'URL publique ais-pre-...",
          'info'
        );
      } else {
        showToast(
          result.error || `Réponse HTTP ${result.status} reçue depuis le webhook.`,
          'error'
        );
      }
    } finally {
      setTestingWebhook(false);
    }
  };

  useEffect(() => {
    void runFullDiagnostics(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectTestPatient = (patientId: string) => {
    setTestPatientId(patientId);
    const pat = patients.find((p) => p.id === patientId);
    if (pat?.phone) {
      setTestPhone(pat.phone);
      setTestPhoneEdited(true);
    } else if (!patientId) {
      setTestPhoneEdited(false);
      setTestPhone(clinicSettings?.phone || '+212603710593');
    }
  };

  const handleSendTestSms = async () => {
    const cleanedPhone = testPhone.trim();
    if (cleanedPhone.replace(/\D/g, '').length < 6) {
      showToast('Veuillez saisir un numéro de téléphone valide pour le test.', 'error');
      return;
    }
    const nativeSmsUri = buildSmsUri(cleanedPhone, smsPreview);
    const smsConfigured = Boolean(systemHealth?.smsGateway?.configured);
    if (!smsConfigured && nativeSmsUri) {
      triggerExternalActionLink(nativeSmsUri, false);
    }

    setSendingTest(true);
    try {
      const targetName = selectedTestPatientName || 'Patient Test';
      const gwRes = await sendSmsViaGateway({
        to: cleanedPhone,
        message: smsPreview,
        patientName: targetName,
        clinicName: form.clinicName || clinicSettings?.clinicName,
      });
      const nowTime = new Date().toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const resolvedSmsUri = gwRes.smsUri || nativeSmsUri;
      if (!gwRes.ok && smsConfigured) {
        showToast(gwRes.error || "Erreur lors du test d'envoi SMS.", 'error');
        return;
      }
      setTestResult({
        channel: 'SMS',
        phone: cleanedPhone,
        patientName: targetName,
        message: smsPreview,
        sentAt: nowTime,
        segments: smsSegmentCount,
        mode: gwRes.delivered ? gwRes.mode : 'messages_natif',
        delivered: gwRes.delivered,
        providerId: gwRes.providerId,
        smsUri: resolvedSmsUri,
        detail: gwRes.detail,
      });
      logActivity({
        category: 'administration',
        title: gwRes.delivered
          ? `Test SMS réel envoyé (${gwRes.mode})`
          : 'Test Messages (sms:) lancé (mode test)',
        detail: `Destinataire : ${cleanedPhone} (${targetName}) · ${smsPreview}`,
        section: 'settings',
      });
      showToast(
        gwRes.delivered
          ? `SMS réel expédié vers ${cleanedPhone} (${gwRes.mode}).`
          : `Messages (SMS) ouvert pour ${cleanedPhone} en attendant vos clés Twilio.`,
        'success'
      );
    } finally {
      setSendingTest(false);
    }
  };

  const handleSendTestWhatsApp = async () => {
    const cleanedPhone = testPhone.trim();
    if (cleanedPhone.replace(/\D/g, '').length < 6) {
      showToast('Veuillez saisir un numéro WhatsApp valide pour le test.', 'error');
      return;
    }
    const fallbackWaUrl = buildWhatsAppUrl(cleanedPhone, smsPreview);
    const waConfigured = Boolean(systemHealth?.whatsappGateway?.configured);
    if (!waConfigured && fallbackWaUrl) {
      triggerExternalActionLink(fallbackWaUrl, true);
    }

    setSendingWhatsAppTest(true);
    try {
      const targetName = selectedTestPatientName || 'Patient Test';
      const gwRes = await sendWhatsAppViaGateway({
        to: cleanedPhone,
        message: smsPreview,
        patientName: targetName,
        appointmentDate: formatDateFR(todayISO()),
        appointmentTime: '10:30',
        actType: 'Consultation de contrôle',
        clinicName: form.clinicName || clinicSettings?.clinicName,
        templateMode: form.whatsappTemplateMode,
        templateName: form.whatsappTemplateName.trim() || undefined,
        templateLang: form.whatsappTemplateLang.trim() || undefined,
        templateNoParams: form.whatsappTemplateNoParams,
      });
      const nowTime = new Date().toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const resolvedWaUrl = gwRes.waUrl || fallbackWaUrl;
      if (!gwRes.ok && waConfigured) {
        showToast(gwRes.error || "Erreur lors du test d'envoi WhatsApp.", 'error');
        return;
      }
      if (waConfigured && !gwRes.delivered && resolvedWaUrl) {
        triggerExternalActionLink(resolvedWaUrl, true);
      }
      setTestResult({
        channel: 'WhatsApp',
        phone: cleanedPhone,
        patientName: targetName,
        message: smsPreview,
        sentAt: nowTime,
        segments: smsSegmentCount,
        mode: gwRes.delivered ? gwRes.mode : 'wa.me_direct',
        delivered: gwRes.delivered,
        providerId: gwRes.providerId,
        waUrl: resolvedWaUrl,
        detail: gwRes.detail,
      });
      logActivity({
        category: 'administration',
        title: gwRes.delivered
          ? `Test WhatsApp Business réel envoyé (${gwRes.mode})`
          : 'Test WhatsApp ouvert (lien direct wa.me)',
        detail: `Destinataire : ${cleanedPhone} (${targetName}) · ${smsPreview}`,
        section: 'settings',
      });
      showToast(
        gwRes.delivered
          ? `Message WhatsApp réel expédié vers ${cleanedPhone} via Meta Cloud API.`
          : `WhatsApp ouvert pour ${cleanedPhone} via wa.me (en attendant vos clés Meta).`,
        'success'
      );
    } finally {
      setSendingWhatsAppTest(false);
    }
  };

  const handleSendTestCall = () => {
    const cleanedPhone = testPhone.trim();
    const telUri = buildTelUri(cleanedPhone);
    if (!telUri) {
      showToast('Veuillez saisir un numéro de téléphone valide pour lancer un appel.', 'error');
      return;
    }
    triggerExternalActionLink(telUri, false);
    const targetName = selectedTestPatientName || 'Patient Test';
    const nowTime = new Date().toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setTestResult({
      channel: 'Appel',
      phone: cleanedPhone,
      patientName: targetName,
      message: `Appel téléphonique direct initié vers ${cleanedPhone}.`,
      sentAt: nowTime,
      segments: 1,
      mode: 'tel_natif',
      delivered: true,
      telUri,
      detail: 'Numérotation lancée via le gestionnaire téléphonique natif de votre appareil.',
    });
    logActivity({
      category: 'administration',
      title: `Test d'appel lancé (${targetName})`,
      detail: `Numéro composé : ${cleanedPhone}`,
      section: 'settings',
    });
    showToast(`Appel initié vers ${cleanedPhone}.`, 'info');
  };

  const handleVerifyGateways = async () => {
    setVerifyingGateways(true);
    try {
      const report = await verifyMessagingGateways();
      if (!report) {
        showToast('Impossible de vérifier les passerelles serveur pour le moment.', 'error');
        return;
      }
      setGatewayVerifyReport(report);
      setSystemHealth((prev) =>
        prev
          ? {
              ...prev,
              smsGateway: report.smsGateway,
              whatsappGateway: report.whatsappGateway,
            }
          : prev
      );
      void refreshGatewayCapabilities();
      if (report.twilio.reachable && report.metaWhatsApp.reachable) {
        showToast('Twilio SMS et Meta WhatsApp Cloud API vérifiés avec succès.', 'success');
      } else if (report.twilio.reachable || report.metaWhatsApp.reachable) {
        showToast('Vérification terminée : une passerelle est active, consultez les détails ci-dessous.', 'info');
      } else {
        showToast('Variables Twilio / Meta manquantes ou invalides côté serveur.', 'info');
      }
    } finally {
      setVerifyingGateways(false);
    }
  };

  const handleTriggerSmsNow = async () => {
    if (sendingNow) return;
    setSendingNow(true);
    try {
      const count = await runDueSmsReminders(true);
      showToast(
        count > 0 ? `${count} rappel(s) SMS envoyé(s).` : 'Aucun rappel SMS en attente dans cette fenêtre.',
        count > 0 ? 'success' : 'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'envoi des rappels SMS.", 'error');
    } finally {
      setSendingNow(false);
    }
  };

  const buildClinicSettingsPayload = () => {
    const chairs = form.chairsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    return {
      clinicName: form.clinicName.trim().slice(0, 150) || 'Cabinet Dentaire Dr. Sara Bchi',
      subtitle: form.subtitle.trim().slice(0, 150),
      address: form.address.trim().slice(0, 250),
      phone: form.phone.trim().slice(0, 40),
      email: form.email.trim().slice(0, 150),
      ice: form.ice.trim().slice(0, 40),
      ifNumber: form.ifNumber.trim().slice(0, 40),
      patente: form.patente.trim().slice(0, 40),
      inpe: form.inpe.trim().slice(0, 40),
      currency: 'MAD',
      chairs: chairs.length > 0 ? chairs : ['Fauteuil 1'],
      workingHours: {
        start: form.start || '09:00',
        end: form.end || '18:00',
        lunchStart: form.lunchStart || '13:00',
        lunchEnd: form.lunchEnd || '15:00',
        saturdayStart: form.saturdayStart || '09:00',
        saturdayEnd: form.saturdayEnd || '13:00',
      },
      smsReminders: {
        enabled: form.smsEnabled,
        hoursBefore: Math.max(1, Math.min(72, Number(form.smsHoursBefore) || 24)),
        template:
          form.smsTemplate.trim().slice(0, 260) || DEFAULT_SMS_REMINDER_SETTINGS.template,
        whatsappTemplateMode: form.whatsappTemplateMode,
        whatsappTemplateName: form.whatsappTemplateName.trim().slice(0, 120),
        whatsappTemplateLang: form.whatsappTemplateLang.trim().slice(0, 20) || 'fr',
        whatsappTemplateNoParams: Boolean(form.whatsappTemplateNoParams),
        whatsappPhoneNumberId: phoneIdLooksLikePhoneNumber
          ? ''
          : form.whatsappPhoneNumberId.trim().slice(0, 40),
        whatsappGraphVersion: form.whatsappGraphVersion.trim().slice(0, 16) || 'v25.0',
      },
      ...(!clinicSettings
        ? {
            invoiceCounter: 0,
            quoteCounter: 0,
            receiptCounter: 0,
            betaZeroInitialized: true,
          }
        : {}),
    };
  };

  const syncWhatsAppServerConfig = async (verifyAfterSave = false): Promise<boolean> => {
    if (phoneIdLooksLikePhoneNumber) {
      showToast(
        "Le Phone Number ID Meta doit être l'identifiant numérique (~15 chiffres), pas votre numéro +212...",
        'error'
      );
      return false;
    }

    setSavingWhatsAppConfig(true);
    try {
      const saveRes = await saveWhatsAppServerConfig({
        accessToken: metaTokenInput.trim() || undefined,
        phoneNumberId: form.whatsappPhoneNumberId.trim(),
        graphVersion: form.whatsappGraphVersion.trim() || 'v25.0',
        templateMode: form.whatsappTemplateMode,
        templateName: form.whatsappTemplateName.trim(),
        templateLang: form.whatsappTemplateLang.trim() || 'fr',
        templateNoParams: Boolean(form.whatsappTemplateNoParams),
      });

      if (!saveRes.ok) {
        showToast(saveRes.error || 'Impossible de mettre à jour la configuration WhatsApp.', 'error');
        return false;
      }

      if (metaTokenInput.trim()) {
        setMetaTokenInput('');
        setShowMetaToken(false);
      }

      if (saveRes.status) {
        setSystemHealth((prev) =>
          prev
            ? {
                ...prev,
                whatsappGateway: saveRes.status,
              }
            : prev
        );
      }

      await refreshGatewayCapabilities();

      if (verifyAfterSave) {
        await saveRecord('settings', 'clinic', buildClinicSettingsPayload(), !clinicSettings);
        const report = await verifyMessagingGateways();
        if (report) {
          setGatewayVerifyReport(report);
          setSystemHealth((prev) =>
            prev
              ? {
                  ...prev,
                  smsGateway: report.smsGateway,
                  whatsappGateway: report.whatsappGateway,
                }
              : prev
          );
          if (report.metaWhatsApp.reachable) {
            showToast(
              `Meta WhatsApp vérifié : ${report.metaWhatsApp.verifiedName} (${report.metaWhatsApp.displayPhoneNumber || 'actif'}).`,
              'success'
            );
          } else {
            showToast(
              report.metaWhatsApp.error ||
                'Configuration enregistrée. Renseignez un jeton et un Phone Number ID valides pour activer Meta.',
              'info'
            );
          }
        }
      }
      return true;
    } finally {
      setSavingWhatsAppConfig(false);
    }
  };

  const handleClearRuntimeWhatsAppConfig = async () => {
    if (clearingWhatsAppConfig) return;
    setClearingWhatsAppConfig(true);
    try {
      const res = await clearWhatsAppServerConfig();
      if (!res.ok) {
        showToast(res.error || 'Impossible de réinitialiser le jeton temporaire.', 'error');
        return;
      }
      setMetaTokenInput('');
      if (res.status) {
        setSystemHealth((prev) =>
          prev
            ? {
                ...prev,
                whatsappGateway: res.status,
              }
            : prev
        );
      }
      await refreshGatewayCapabilities();
      showToast('Jeton temporaire serveur effacé.', 'info');
    } finally {
      setClearingWhatsAppConfig(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    if (!form.clinicName.trim()) {
      setActiveTab('general');
      showToast('Veuillez renseigner le nom du cabinet.', 'error');
      return;
    }
    if (activeTab === 'messagerie' && phoneIdLooksLikePhoneNumber) {
      showToast(
        "Le Phone Number ID Meta doit être l'identifiant numérique (~15 chiffres) et non un numéro de téléphone.",
        'error'
      );
      return;
    }

    setSavingSettings(true);
    try {
      await saveRecord('settings', 'clinic', buildClinicSettingsPayload(), !clinicSettings);

      if (activeTab === 'messagerie' || metaTokenInput.trim() || form.whatsappPhoneNumberId.trim()) {
        await syncWhatsAppServerConfig(false);
      }

      showToast(
        activeTab === 'messagerie'
          ? 'Paramètres de messagerie WhatsApp & SMS enregistrés.'
          : 'Paramètres du cabinet enregistrés.',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erreur lors de l'enregistrement des paramètres.", 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  if (!canAccessSection(activeRole, 'settings')) {
    return <AccessDeniedView sectionLabel="Paramètres du Cabinet" />;
  }

  const publicOrigin =
    typeof window !== 'undefined'
      ? window.location.origin.includes('://ais-dev-')
        ? window.location.origin.replace('://ais-dev-', '://ais-pre-')
        : window.location.origin
      : '';

  return (
    <div className="max-w-3xl space-y-4">
      <div
        role="tablist"
        aria-label="Sections des paramètres"
        className="flex sm:inline-flex overflow-x-auto scrollbar-none max-w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900 p-1 gap-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'general'}
          onClick={() => setActiveTab('general')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 min-h-[40px] text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'general'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Building2 className="h-3.5 w-3.5 shrink-0" />
          <span>Paramètres du Cabinet</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'messagerie'}
          onClick={() => setActiveTab('messagerie')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 min-h-[40px] text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'messagerie'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" />
          <span>Messagerie</span>
          {dueSmsAppointments.length > 0 && (
            <span className="font-mono tabular-nums text-[11px] text-[#1598C7] dark:text-sky-400">
              ({dueSmsAppointments.length})
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'diagnostics'}
          onClick={() => {
            setActiveTab('diagnostics');
            void runFullDiagnostics(true);
          }}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 min-h-[40px] text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'diagnostics'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Wifi className="h-3.5 w-3.5 shrink-0" />
          <span>Diagnostic Réseau</span>
        </button>
      </div>

      {activeTab === 'diagnostics' ? (
        <div className="space-y-4 text-xs">
          {/* 1. Connectivité API Backend, Firestore, Déploiement & Mobile */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-start gap-2.5">
                <Server className="h-4 w-4 text-[#1598C7] dark:text-sky-400 mt-0.5 shrink-0" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Connectivité API Backend &amp; Environnement Mobile
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    État en temps réel du serveur Express, de Firestore, de l'URL publique des webhooks et du rendu iOS/Android
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={checkingDiagnostics}
                onClick={() => void runFullDiagnostics(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#163B63] dark:bg-sky-600 px-3.5 py-2 min-h-[40px] text-xs font-medium text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingDiagnostics ? 'animate-spin' : ''}`} />
                <span>{checkingDiagnostics ? 'Analyse...' : 'Tester la connectivité'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Server className="h-3.5 w-3.5 shrink-0" />
                  <span>API Backend Express</span>
                </p>
                <p
                  className={`font-semibold tabular-nums ${
                    systemHealth?.ok
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : runtimeIndependence.isStandaloneHost
                      ? 'text-sky-700 dark:text-sky-400'
                      : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {systemHealth?.ok
                    ? `Connectée (${backendLatencyMs ?? '—'} ms)`
                    : runtimeIndependence.isStandaloneHost
                    ? 'Mode autonome sans backend'
                    : backendError || 'Hors ligne'}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                  {systemHealth?.ok
                    ? `Mode : ${systemHealth.mode} · Port API actif`
                    : runtimeIndependence.isStandaloneHost
                    ? 'SMS natif & WhatsApp wa.me actifs'
                    : `Mode : ${systemHealth?.mode || 'inconnu'}`}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>Firestore Cloud</span>
                </p>
                <p
                  className={`font-semibold tabular-nums ${
                    firestoreCheck?.ok
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {firestoreCheck
                    ? firestoreCheck.ok
                      ? `Synchronisée (${firestoreCheck.latencyMs} ms)`
                      : 'Erreur réseau'
                    : 'Vérification...'}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                  {systemHealth?.firebase.projectId || firebaseConfig.projectId}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Globe className="h-3.5 w-3.5 shrink-0" />
                  <span>Accès Public Webhooks</span>
                </p>
                <p
                  className={`font-semibold tabular-nums ${
                    deploymentStatus?.isSharedLive
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : runtimeIndependence.isStandaloneHost
                      ? 'text-sky-700 dark:text-sky-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {deploymentStatus?.isSharedLive
                    ? `Publiée (HTTP ${deploymentStatus.sharedHttpStatus ?? 200})`
                    : deploymentStatus?.redirectedToAuth
                    ? `Protégée Auth (HTTP ${deploymentStatus.sharedHttpStatus ?? 302})`
                    : runtimeIndependence.isEmbeddedNative
                    ? 'App native embarquée'
                    : runtimeIndependence.isStandaloneHost
                    ? 'Hébergement autonome'
                    : 'Aperçu privé ais-dev'}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  {deploymentStatus?.isSharedLive
                    ? 'Accessible pour Meta & Twilio'
                    : deploymentStatus?.redirectedToAuth
                    ? 'Accès Google requis (Meta bloqué)'
                    : runtimeIndependence.isStandaloneHost
                    ? 'Ajoutez une URL Cloud Run si besoin Meta API'
                    : 'Publiez ou déployez sur Firebase Hosting'}
                </p>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Smartphone className="h-3.5 w-3.5 shrink-0" />
                  <span>Rendu Plateforme &amp; Safe-Area</span>
                </p>
                <p className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {runtimeIndependence.runtimeKind === 'tauri'
                    ? 'Desktop Natif Tauri'
                    : mobileDiagnostics.isNativeCapacitor
                    ? `Capacitor ${mobileDiagnostics.platform.toUpperCase()}`
                    : mobileDiagnostics.isStandalonePwa
                    ? 'PWA Standalone'
                    : 'Navigateur Web'}
                  {' · '}
                  {mobileDiagnostics.viewportWidth}×{mobileDiagnostics.viewportHeight}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                  Safe-Area H:{mobileDiagnostics.safeAreaInsets.top} B:{mobileDiagnostics.safeAreaInsets.bottom} · DPR {mobileDiagnostics.devicePixelRatio}
                </p>
              </div>
            </div>

            {publicOrigin && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Webhook public Meta WhatsApp :{' '}
                    </span>
                    <code className="font-mono text-[10px] text-slate-800 dark:text-slate-200 break-all">
                      {publicOrigin}/api/whatsapp/webhook
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(`${publicOrigin}/api/whatsapp/webhook`).then(() => {
                        showToast('URL Webhook Meta copiée.', 'success');
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Copier</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Webhook public SMS / Twilio :{' '}
                    </span>
                    <code className="font-mono text-[10px] text-slate-800 dark:text-slate-200 break-all">
                      {publicOrigin}/api/sms/webhook
                    </code>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">
                      {' '}· (ou <code className="font-mono">/api/twilio/webhook</code>)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(`${publicOrigin}/api/sms/webhook`).then(() => {
                        showToast('URL Webhook SMS/Twilio copiée.', 'success');
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Copier</span>
                  </button>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Note : http://127.0.0.1:3000 est uniquement interne au serveur Cloud. Depuis votre navigateur ou Meta/Twilio, utilisez toujours l'URL HTTPS Cloud ci-dessus.
                </p>
              </div>
            )}

            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/25 p-3.5 space-y-2.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-emerald-950 dark:text-emerald-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>Indépendance Google AI Studio &amp; Serveur API autonome</span>
                </div>
                <span className="rounded border border-emerald-300 dark:border-emerald-700 bg-white/80 dark:bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                  {runtimeIndependence.runtimeKind === 'tauri'
                    ? 'Desktop Natif Tauri (Autonome)'
                    : runtimeIndependence.runtimeKind === 'capacitor'
                    ? 'Mobile Natif Capacitor (Autonome)'
                    : runtimeIndependence.isAiStudioHost
                    ? 'Aperçu AI Studio (Firestore direct actif)'
                    : 'Hébergement Web Autonome (Hors AI Studio)'}
                </span>
              </div>
              <p className="text-emerald-900 dark:text-emerald-200/90 leading-relaxed">
                Les dossiers patients, rendez-vous, odontogrammes, factures et paiements dialoguent directement avec Firebase (<code>{firebaseConfig.projectId}</code>) et le cache hors ligne IndexedDB (100 Mo). <strong>Le logiciel continue à fonctionner même si Google AI Studio est fermé</strong> dès lors qu’il est déployé sur{' '}
                <code>{DEFAULT_STANDALONE_HOSTING_URL}</code> ou installé via Tauri (Windows / Mac M) / Capacitor (iOS / Android).
              </p>
              <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end pt-1">
                <div className="flex-1 min-w-0">
                  <label className="block font-medium text-emerald-950 dark:text-emerald-200 mb-1">
                    URL Serveur API Backend autonome optionnel (Twilio / Meta Cloud sur Cloud Run ou VPS)
                  </label>
                  <input
                    type="url"
                    value={customApiBaseInput}
                    onChange={(e) => setCustomApiBaseInput(e.target.value)}
                    placeholder="https://votre-serveur-cabinet.run.app (laisser vide = mode autonome)"
                    className="w-full rounded-lg border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-100"
                  />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const saved = setConfiguredApiBaseUrl(customApiBaseInput);
                      setCustomApiBaseInput(saved);
                      setRuntimeIndependence(getRuntimeIndependenceInfo());
                      void runFullDiagnostics(true);
                      showToast(
                        saved
                          ? `Serveur API autonome enregistré : ${saved}`
                          : 'Mode client autonome activé (aucun serveur externe requis).',
                        'success'
                      );
                    }}
                    className="rounded-lg bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 min-h-[34px] text-[11px] font-semibold text-white whitespace-nowrap"
                  >
                    Enregistrer URL API
                  </button>
                  {customApiBaseInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfiguredApiBaseUrl('');
                        setCustomApiBaseInput('');
                        setRuntimeIndependence(getRuntimeIndependenceInfo());
                        void runFullDiagnostics(true);
                        showToast('URL API personnalisée réinitialisée.', 'info');
                      }}
                      className="rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 min-h-[34px] text-[11px] font-medium text-emerald-900 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      Effacer
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 2. Testeur manuel de l'URL Webhook Twilio / WhatsApp */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Testeur manuel Webhook Twilio &amp; Meta WhatsApp
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Simulez la vérification Meta (?hub.mode=subscribe) ou une requête POST entrante pour confirmer la réception côté serveur
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Verify Token :{' '}
                {webhookDiagnostics?.verifyTokenConfigured ? 'Configuré (Secret)' : 'Non défini'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setWebhookChannel('whatsapp');
                  setWebhookTargetUrl('/api/whatsapp/webhook');
                  setWebhookTestMode('get_challenge');
                }}
                className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  webhookTargetUrl === '/api/whatsapp/webhook'
                    ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                Route Meta (/api/whatsapp/webhook)
              </button>
              <button
                type="button"
                onClick={() => {
                  setWebhookChannel('sms');
                  setWebhookTargetUrl('/api/sms/webhook');
                  setWebhookTestMode('post_sample');
                }}
                className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  webhookTargetUrl === '/api/sms/webhook'
                    ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                Route SMS (/api/sms/webhook)
              </button>
              <button
                type="button"
                onClick={() => {
                  setWebhookChannel('twilio');
                  setWebhookTargetUrl('/api/twilio/webhook');
                  setWebhookTestMode('post_sample');
                }}
                className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  webhookTargetUrl === '/api/twilio/webhook'
                    ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                Route Twilio (/api/twilio/webhook)
              </button>
              {publicOrigin && (
                <button
                  type="button"
                  onClick={() => {
                    setWebhookChannel('whatsapp');
                    setWebhookTargetUrl(`${publicOrigin}/api/whatsapp/webhook`);
                    setWebhookTestMode('get_challenge');
                  }}
                  className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    webhookTargetUrl === `${publicOrigin}/api/whatsapp/webhook`
                      ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  URL Publique Meta (ais-pre)
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-6">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  URL du Webhook à tester
                </label>
                <input
                  type="text"
                  value={webhookTargetUrl}
                  onChange={(e) => setWebhookTargetUrl(e.target.value)}
                  placeholder="/api/whatsapp/webhook ou https://..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-3">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Canal &amp; Méthode
                </label>
                <select
                  value={`${webhookChannel}:${webhookTestMode}`}
                  onChange={(e) => {
                    const [ch, md] = e.target.value.split(':') as [
                      'whatsapp' | 'sms' | 'twilio',
                      'get_challenge' | 'post_sample',
                    ];
                    setWebhookChannel(ch);
                    setWebhookTestMode(md);
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="whatsapp:get_challenge">Meta GET (Challenge)</option>
                  <option value="whatsapp:post_sample">Meta POST (JSON)</option>
                  <option value="sms:post_sample">SMS POST (Form)</option>
                  <option value="sms:get_challenge">SMS GET (Ping)</option>
                  <option value="twilio:post_sample">Twilio POST (Form)</option>
                  <option value="twilio:get_challenge">Twilio GET (Ping)</option>
                </select>
              </div>

              <div className="sm:col-span-3">
                <button
                  type="button"
                  disabled={testingWebhook}
                  onClick={() => void handleManualWebhookTest()}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 min-h-[40px] text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  <span>{testingWebhook ? 'Test en cours...' : 'Tester le webhook'}</span>
                </button>
              </div>
            </div>

            {webhookChannel === 'whatsapp' && webhookTestMode === 'get_challenge' && (
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Jeton hub.verify_token personnalisé (optionnel)
                </label>
                <input
                  type="text"
                  value={webhookVerifyTokenInput}
                  onChange={(e) => setWebhookVerifyTokenInput(e.target.value)}
                  placeholder="Laissez vide pour tester automatiquement avec WHATSAPP_WEBHOOK_VERIFY_TOKEN du serveur"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            )}

            {webhookTestResult && (
              <div
                className={`rounded-lg border p-3.5 space-y-2 ${
                  webhookTestResult.ok
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : webhookTestResult.redirectedToAuth
                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30'
                    : 'border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      webhookTestResult.ok
                        ? 'text-emerald-800 dark:text-emerald-300'
                        : webhookTestResult.redirectedToAuth
                        ? 'text-amber-800 dark:text-amber-300'
                        : 'text-red-800 dark:text-red-300'
                    }`}
                  >
                    {webhookTestResult.ok
                      ? `Succès : Webhook accessible (${webhookTestResult.method} HTTP ${webhookTestResult.status})`
                      : webhookTestResult.redirectedToAuth
                      ? `Redirection Google Auth détectée (HTTP ${webhookTestResult.status})`
                      : `Échec du test (${webhookTestResult.method} HTTP ${webhookTestResult.status || 'Réseau'})`}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                    {webhookTestResult.latencyMs} ms
                    {webhookTestResult.corsAllowOrigin
                      ? ` · CORS: ${webhookTestResult.corsAllowOrigin}`
                      : ''}
                    {webhookTestResult.isInternalDirect ? ' · Route Express directe' : ''}
                  </span>
                </div>

                <p className="font-mono text-[10px] text-slate-600 dark:text-slate-300 break-all">
                  Cible testée : {webhookTestResult.testedUrl}
                </p>

                {webhookTestResult.redirectedToAuth && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
                    L'environnement d'aperçu privé (ais-dev-...) demande une session Google côté proxy externe. Cliquez sur Share/Publish dans AI Studio pour activer l'URL publique (ais-pre-...) ou testez directement « Route Backend Meta » ci-dessus pour valider votre serveur Express.
                  </p>
                )}

                {webhookTestResult.error && (
                  <p className="text-[11px] text-red-700 dark:text-red-300">
                    {webhookTestResult.error}
                  </p>
                )}

                {webhookTestResult.responsePreview && (
                  <pre className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-[10px] text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                    {webhookTestResult.responsePreview}
                  </pre>
                )}
              </div>
            )}
          </div>

          {/* 3. Journal en direct des requêtes reçues par /api/whatsapp/webhook et /api/twilio/webhook */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Journal temps réel des requêtes Webhook (En-têtes &amp; Payloads)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Capture en direct les en-têtes HTTP, signatures HMAC (Meta/Twilio), paramètres Query, IP source et charges utiles brutes sur /api/whatsapp/webhook et /api/sms/webhook
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLiveWebhookPolling((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 min-h-[36px] text-[11px] font-medium transition-colors whitespace-nowrap ${
                    liveWebhookPolling
                      ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      liveWebhookPolling ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                    }`}
                  />
                  <span>{liveWebhookPolling ? 'Temps réel actif' : 'Temps réel en pause'}</span>
                </button>
                <button
                  type="button"
                  disabled={refreshingWebhookLog}
                  onClick={() => void handleRefreshWebhookLog()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 min-h-[36px] text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingWebhookLog ? 'animate-spin' : ''}`} />
                  <span>Actualiser</span>
                </button>
                <button
                  type="button"
                  disabled={clearingWebhookLog || !webhookDiagnostics?.recentEvents?.length}
                  onClick={() => void handleClearWebhookLogs()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 min-h-[36px] text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-700 hover:border-red-200 dark:hover:bg-red-950/30 dark:hover:text-red-300 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Vider</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'all', label: 'Tous les canaux' },
                    { key: 'whatsapp', label: 'Meta WhatsApp' },
                    { key: 'sms', label: 'SMS' },
                    { key: 'twilio', label: 'Twilio' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setWebhookLogFilter(item.key);
                      void handleRefreshWebhookLog(item.key);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      webhookLogFilter === item.key
                        ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {webhookDiagnostics?.signatureSecretsConfigured && (
                <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                  HMAC Meta :{' '}
                  {webhookDiagnostics.signatureSecretsConfigured.metaAppSecret
                    ? 'Actif'
                    : 'Non défini'}{' '}
                  · Twilio Auth :{' '}
                  {webhookDiagnostics.signatureSecretsConfigured.twilioAuthToken
                    ? 'Actif'
                    : 'Non défini'}
                </span>
              )}
            </div>

            {webhookDiagnostics?.recentEvents && webhookDiagnostics.recentEvents.length > 0 ? (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {webhookDiagnostics.recentEvents.map((ev) => (
                  <div key={ev.id} className="py-3 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          <span className="uppercase font-mono text-[11px] text-sky-700 dark:text-sky-400">
                            {ev.channel}
                          </span>
                          {' · '}
                          <span className="font-mono text-[11px]">{ev.method}</span>{' '}
                          <code className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {ev.path}
                          </code>
                          {' · '}
                          <span
                            className={`font-mono text-[11px] font-semibold ${
                              ev.statusCode >= 200 && ev.statusCode < 300
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            HTTP {ev.statusCode}
                          </span>
                          {typeof ev.durationMs === 'number' && (
                            <span className="font-mono tabular-nums text-[10px] text-slate-400 dark:text-slate-500">
                              {' '}· {ev.durationMs} ms
                            </span>
                          )}
                          {typeof ev.payloadBytes === 'number' && (
                            <span className="font-mono tabular-nums text-[10px] text-slate-400 dark:text-slate-500">
                              {' '}· {ev.payloadBytes} o
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                          {ev.summary}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                          {ev.remoteIp && <span>IP : {ev.remoteIp}</span>}
                          {ev.signature && ev.signature.headerName !== 'none' && (
                            <span
                              className={
                                ev.signature.status === 'valid'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : ev.signature.status === 'invalid'
                                  ? 'text-red-700 dark:text-red-400 font-semibold'
                                  : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {ev.signature.headerName} :{' '}
                              {ev.signature.status === 'valid'
                                ? 'Signature valide'
                                : ev.signature.status === 'invalid'
                                ? 'Signature invalide'
                                : ev.signature.present
                                ? 'Présente (secret absent)'
                                : 'Absente'}
                            </span>
                          )}
                          {ev.extractedMeta?.wamid && (
                            <span>wamid : {ev.extractedMeta.wamid}</span>
                          )}
                          {ev.extractedMeta?.messageSid && (
                            <span>SID : {ev.extractedMeta.messageSid}</span>
                          )}
                          {ev.extractedMeta?.status && (
                            <span>Statut : {ev.extractedMeta.status}</span>
                          )}
                          {ev.extractedMeta?.errorCode && (
                            <span className="text-red-600 dark:text-red-400">
                              Code err. : {ev.extractedMeta.errorCode}
                            </span>
                          )}
                        </div>
                        {ev.diagnosticHint && (
                          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            Diagnostic : {ev.diagnosticHint}
                          </p>
                        )}
                      </div>
                      <div className="text-right shrink-0 space-y-1">
                        <p className="font-mono tabular-nums text-[10px] text-slate-500 dark:text-slate-400">
                          {new Date(ev.receivedAt).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </p>
                        <p className="font-mono text-[10px] text-slate-400 dark:text-slate-500">
                          {ev.eventType}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard
                              ?.writeText(JSON.stringify(ev, null, 2))
                              .then(() => {
                                showToast('Trace webhook JSON copiée.', 'success');
                              });
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                        >
                          <Copy className="h-2.5 w-2.5" />
                          <span>Copier JSON</span>
                        </button>
                      </div>
                    </div>

                    {(ev.headers ||
                      ev.bodyPreview ||
                      ev.rawBodyPreview ||
                      (ev.query && Object.keys(ev.query).length > 0)) && (
                      <details className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 px-3 py-2">
                        <summary className="cursor-pointer select-none text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          Inspecter les en-têtes HTTP et la charge utile capturée
                        </summary>
                        <div className="mt-2 space-y-2">
                          {ev.query && Object.keys(ev.query).length > 0 && (
                            <div>
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                                Paramètres Query
                              </p>
                              <pre className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-[10px] text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                                {JSON.stringify(ev.query, null, 2)}
                              </pre>
                            </div>
                          )}
                          {ev.headers && Object.keys(ev.headers).length > 0 && (
                            <div>
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                                En-têtes entrants
                              </p>
                              <pre className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-[10px] text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                                {JSON.stringify(ev.headers, null, 2)}
                              </pre>
                            </div>
                          )}
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                              Corps structuré ({ev.contentType || 'aucun Content-Type'})
                            </p>
                            <pre className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-[10px] text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                              {ev.bodyPreview || '(corps vide)'}
                            </pre>
                          </div>
                          {ev.rawBodyPreview && ev.rawBodyPreview !== ev.bodyPreview && (
                            <div>
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1">
                                Charge utile brute reçue ({ev.payloadBytes ?? 0} octets)
                              </p>
                              <pre className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 font-mono text-[10px] text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                                {ev.rawBodyPreview}
                              </pre>
                            </div>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
                Aucune requête webhook capturée pour ce filtre. Cliquez sur « Tester le webhook » ci-dessus ou attendez un appel Meta/Twilio en temps réel.
              </p>
            )}
          </div>
        </div>
      ) : (
      <form
        onSubmit={handleSave}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 space-y-5 text-xs"
      >
        {activeTab === 'general' ? (
          <div className="space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Paramètres du Cabinet & Identifiants Fiscaux
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Nom du cabinet
                </label>
                <input
                  value={form.clinicName}
                  onChange={(e) => setForm({ ...form, clinicName: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Sous-titre / Spécialité
                </label>
                <input
                  value={form.subtitle}
                  onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Téléphone
                </label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email
                </label>
                <input
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Adresse complète
              </label>
              <input
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />
            </div>
            <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-3">
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                Horaires de consultation sur rendez-vous
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Lun–Ven ouverture
                  </label>
                  <input
                    type="time"
                    value={form.start}
                    onChange={(e) => setForm({ ...form, start: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Pause début
                  </label>
                  <input
                    type="time"
                    value={form.lunchStart}
                    onChange={(e) => setForm({ ...form, lunchStart: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Reprise après-midi
                  </label>
                  <input
                    type="time"
                    value={form.lunchEnd}
                    onChange={(e) => setForm({ ...form, lunchEnd: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Lun–Ven fermeture
                  </label>
                  <input
                    type="time"
                    value={form.end}
                    onChange={(e) => setForm({ ...form, end: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Samedi ouverture
                  </label>
                  <input
                    type="time"
                    value={form.saturdayStart}
                    onChange={(e) => setForm({ ...form, saturdayStart: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1">
                    Samedi fermeture
                  </label>
                  <input
                    type="time"
                    value={form.saturdayEnd}
                    onChange={(e) => setForm({ ...form, saturdayEnd: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                placeholder="ICE"
                value={form.ice}
                onChange={(e) => setForm({ ...form, ice: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
              />
              <input
                placeholder="Identifiant Fiscal (IF)"
                value={form.ifNumber}
                onChange={(e) => setForm({ ...form, ifNumber: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
              />
              <input
                placeholder="Patente"
                value={form.patente}
                onChange={(e) => setForm({ ...form, patente: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
              />
              <input
                placeholder="Code INPE"
                value={form.inpe}
                onChange={(e) => setForm({ ...form, inpe: e.target.value })}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Fauteuils cliniques (séparés par des virgules)
              </label>
              <input
                value={form.chairsText}
                onChange={(e) => setForm({ ...form, chairsText: e.target.value })}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 1. Configuration API Meta / WhatsApp Business */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                <div className="flex items-start gap-2.5">
                  <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Messagerie WhatsApp Business &amp; Jeton Meta
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      Centralisez votre jeton Meta Graph API, l&apos;identifiant Phone Number ID et le modèle officiel. Le jeton saisi est transmis au serveur et n&apos;est jamais stocké dans le navigateur ni dans la base patient.
                    </p>
                  </div>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold shrink-0 ${
                    systemHealth?.whatsappGateway?.configured && !phoneIdLooksLikePhoneNumber
                      ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {systemHealth?.whatsappGateway?.configured && !phoneIdLooksLikePhoneNumber
                    ? 'API Meta active'
                    : 'Configuration à finaliser'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                <div className="sm:col-span-5 space-y-1">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Phone Number ID Meta
                  </label>
                  <input
                    type="text"
                    value={form.whatsappPhoneNumberId}
                    onChange={(e) =>
                      setForm({ ...form, whatsappPhoneNumberId: e.target.value })
                    }
                    placeholder="ex. 582910384726195 (15 chiffres)"
                    className={`w-full rounded-lg border bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono text-xs ${
                      phoneIdLooksLikePhoneNumber
                        ? 'border-red-400 dark:border-red-600 focus:border-red-500'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  />
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Identifiant numérique technique (~15 chiffres sans « + ») affiché dans Meta Developers → API Setup, différent du numéro +212...
                  </p>
                </div>

                <div className="sm:col-span-5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block font-medium text-slate-700 dark:text-slate-300">
                      Jeton d&apos;accès Meta (Access Token)
                    </label>
                    {systemHealth?.whatsappGateway?.maskedToken && (
                      <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                        Actif : {systemHealth.whatsappGateway.maskedToken}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showMetaToken ? 'text' : 'password'}
                      autoComplete="off"
                      value={metaTokenInput}
                      onChange={(e) => setMetaTokenInput(e.target.value)}
                      placeholder={
                        systemHealth?.whatsappGateway?.maskedToken
                          ? 'Laisser vide pour conserver le jeton actif'
                          : 'Collez votre jeton Meta (EAGl...)'
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 pl-3 pr-10 py-2 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMetaToken((v) => !v)}
                      aria-label={showMetaToken ? 'Masquer le jeton' : 'Afficher la saisie'}
                      title={showMetaToken ? 'Masquer le jeton' : 'Afficher la saisie'}
                      className="min-h-[32px] min-w-[32px] flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      {showMetaToken ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Source actuelle :{' '}
                    <strong className="text-slate-700 dark:text-slate-300">
                      {systemHealth?.whatsappGateway?.tokenSource === 'runtime'
                        ? 'Mémoire serveur active (ajoutez aussi WHATSAPP_BUSINESS_TOKEN dans Secrets pour persistance après redémarrage)'
                        : systemHealth?.whatsappGateway?.tokenSource === 'env'
                        ? 'Variable serveur Secrets (WHATSAPP_BUSINESS_TOKEN)'
                        : 'Non configuré'}
                    </strong>
                  </p>
                </div>

                <div className="sm:col-span-2 space-y-1">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Graph API
                  </label>
                  <select
                    value={form.whatsappGraphVersion}
                    onChange={(e) =>
                      setForm({ ...form, whatsappGraphVersion: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-2.5 py-2 font-mono text-xs"
                  >
                    {['v25.0', 'v24.0', 'v22.0', 'v21.0'].map((ver) => (
                      <option key={ver} value={ver}>
                        {ver}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {phoneIdLooksLikePhoneNumber && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 p-3 flex items-start gap-2.5 text-[11px] text-red-800 dark:text-red-200">
                  <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Identifiant incorrect détecté : « {form.whatsappPhoneNumberId.trim()} » est un numéro de téléphone.
                    </p>
                    <p className="leading-relaxed">
                      Dans l&apos;API Meta WhatsApp Cloud, le <strong>Phone Number ID</strong> est un identifiant numérique d&apos;environ 15 chiffres (sans « + ») affiché juste en dessous du numéro dans <em>Meta for Developers → WhatsApp → API Setup</em> (ainsi que dans l&apos;URL <code>graph.facebook.com/v25.0/&lt;PHONE_NUMBER_ID&gt;/messages</code>).
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingWhatsAppConfig || phoneIdLooksLikePhoneNumber}
                    onClick={() => void syncWhatsAppServerConfig(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap"
                  >
                    <KeyRound className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {savingWhatsAppConfig
                        ? 'Vérification...'
                        : 'Enregistrer & Vérifier Meta WhatsApp'}
                    </span>
                  </button>

                  {systemHealth?.whatsappGateway?.tokenSource === 'runtime' && (
                    <button
                      type="button"
                      disabled={clearingWhatsAppConfig}
                      onClick={() => void handleClearRuntimeWhatsAppConfig()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                    >
                      <RotateCcw className="h-3 w-3 shrink-0" />
                      <span>
                        {clearingWhatsAppConfig ? 'Effacement...' : 'Effacer jeton temporaire'}
                      </span>
                    </button>
                  )}
                </div>

                {gatewayVerifyReport?.metaWhatsApp && (
                  <span
                    className={`text-[11px] font-medium ${
                      gatewayVerifyReport.metaWhatsApp.reachable
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {gatewayVerifyReport.metaWhatsApp.reachable
                      ? `Connecté : ${gatewayVerifyReport.metaWhatsApp.verifiedName} (${gatewayVerifyReport.metaWhatsApp.displayPhoneNumber || 'vérifié'})`
                      : gatewayVerifyReport.metaWhatsApp.error}
                  </span>
                )}
              </div>
            </div>

            {/* 2. Templates de rappels de rendez-vous & Paramètres Meta */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-start gap-2.5">
                  <MessageSquare className="h-4 w-4 text-[#1598C7] dark:text-sky-400 mt-0.5 shrink-0" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Templates de rappels de rendez-vous (WhatsApp &amp; SMS)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Sélectionnez un modèle prêt à l&apos;emploi ou personnalisez le texte et le mode de diffusion Meta Cloud API
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5">
                  <input
                    type="checkbox"
                    checked={form.smsEnabled}
                    onChange={(e) => setForm({ ...form, smsEnabled: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    {form.smsEnabled ? 'Rappels automatiques activés' : 'Rappels désactivés'}
                  </span>
                </label>
              </div>

              {/* Modèles rapides du cabinet */}
              <div className="space-y-2">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Bibliothèque de modèles de rappel
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {REMINDER_TEMPLATE_PRESETS.map((preset) => {
                    const isSelected = form.smsTemplate.trim() === preset.content.trim();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setForm({ ...form, smsTemplate: preset.content })}
                        className={`rounded-lg border p-2.5 text-left transition-colors ${
                          isSelected
                            ? 'border-sky-500 dark:border-sky-400 bg-sky-50/80 dark:bg-sky-950/40'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {preset.label}
                          </span>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                          )}
                        </div>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {preset.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Délai avant rendez-vous (heures)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={72}
                    value={form.smsHoursBefore}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        smsHoursBefore: Math.max(1, Math.min(72, Number(e.target.value) || 24)),
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono tabular-nums"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    Recommandé : 24h avant le rendez-vous. Chaque envoi est tracé dans la fiche patient.
                  </p>
                </div>

                <div className="sm:col-span-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block font-medium text-slate-700 dark:text-slate-300">
                      Contenu personnalisé du message
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({ ...form, smsTemplate: DEFAULT_SMS_REMINDER_SETTINGS.template })
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Réinitialiser le modèle</span>
                    </button>
                  </div>

                  <textarea
                    rows={3}
                    maxLength={250}
                    value={form.smsTemplate}
                    onChange={(e) => setForm({ ...form, smsTemplate: e.target.value })}
                    placeholder={DEFAULT_SMS_REMINDER_SETTINGS.template}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs leading-relaxed"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Variables :</span>
                      {['{patient}', '{date}', '{heure}', '{acte}', '{praticien}', '{cabinet}', '{tel}'].map(
                        (token) => (
                          <button
                            key={token}
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                smsTemplate: `${prev.smsTemplate}${prev.smsTemplate.endsWith(' ') || prev.smsTemplate.length === 0 ? '' : ' '}${token}`.slice(
                                  0,
                                  250
                                ),
                              }))
                            }
                            className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                          >
                            {token}
                          </button>
                        )
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {smsPreview.length} car. · {smsSegmentCount} SMS
                    </span>
                  </div>
                </div>
              </div>

              {/* Mode Meta Cloud API : Texte libre vs Template officiel approuvé */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      Format d&apos;envoi Meta WhatsApp Cloud API
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Utilisez « Message texte libre » pour les échanges directs, ou « Template officiel Meta » pour initier un rappel hors fenêtre 24h.
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, whatsappTemplateMode: 'text' })}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        form.whatsappTemplateMode === 'text'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Message texte libre
                    </button>
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, whatsappTemplateMode: 'template' })}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        form.whatsappTemplateMode === 'template'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      Template officiel Meta
                    </button>
                  </div>
                </div>

                {form.whatsappTemplateMode === 'template' && (
                  <div className="space-y-3 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {META_TEMPLATE_PRESETS.map((preset) => (
                        <button
                          key={preset.name}
                          type="button"
                          onClick={() =>
                            setForm({
                              ...form,
                              whatsappTemplateName: preset.name,
                              whatsappTemplateLang: preset.lang,
                              whatsappTemplateNoParams: preset.noParams,
                            })
                          }
                          className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                            form.whatsappTemplateName === preset.name
                              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`}
                        >
                          <p className="font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100">
                            {preset.name}
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                            {preset.description}
                          </p>
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Nom du template Meta approuvé
                        </label>
                        <input
                          type="text"
                          value={form.whatsappTemplateName}
                          onChange={(e) =>
                            setForm({ ...form, whatsappTemplateName: e.target.value })
                          }
                          placeholder="ex. hello_world ou rappel_rdv_cabinet"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Code langue
                        </label>
                        <input
                          type="text"
                          value={form.whatsappTemplateLang}
                          onChange={(e) =>
                            setForm({ ...form, whatsappTemplateLang: e.target.value })
                          }
                          placeholder="fr ou en_US"
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div className="sm:col-span-4 pt-4">
                        <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={form.whatsappTemplateNoParams}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                whatsappTemplateNoParams: e.target.checked,
                              })
                            }
                            className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                          />
                          <span>Template sans variables (ex. hello_world)</span>
                        </label>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Aperçu en direct */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Aperçu du message généré
                  </p>
                  <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    Mode Meta :{' '}
                    {form.whatsappTemplateMode === 'template' && form.whatsappTemplateName
                      ? `template (${form.whatsappTemplateName} · ${form.whatsappTemplateLang})`
                      : 'text (corps personnalisé)'}
                  </span>
                </div>
                <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                  {smsPreview}
                </p>
              </div>
            </div>

            {/* 3. Test d'envoi SMS, WhatsApp & Appels */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-3">
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  Test d&apos;envoi direct (WhatsApp, Messages SMS &amp; Appels)
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Testez immédiatement WhatsApp (Meta API ou wa.me), Messages (Twilio ou sms:) et Appels (tel:) sans impacter vos rappels planifiés
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Patient exemple (optionnel)
                  </label>
                  <select
                    value={testPatientId}
                    onChange={(e) => handleSelectTestPatient(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 text-xs"
                  >
                    <option value="">Patient Test (Kenza El Fassi)</option>
                    {patients.map((p) => {
                      const pName =
                        p.fullName || `${p.firstName || ''} ${p.lastName || ''}`.trim();
                      return (
                        <option key={p.id} value={p.id}>
                          {pName} {p.phone ? `(${p.phone})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Numéro de téléphone de test
                  </label>
                  <input
                    type="tel"
                    value={testPhone}
                    onChange={(e) => {
                      setTestPhoneEdited(true);
                      setTestPhone(e.target.value);
                    }}
                    placeholder="+212 6XX XX XX XX"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 px-3 py-2 font-mono text-xs"
                  />
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={sendingTest || sendingWhatsAppTest}
                    onClick={handleSendTestSms}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1598C7] hover:bg-[#117fa7] px-3 py-2 text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5 shrink-0" />
                    <span>{sendingTest ? 'SMS...' : 'Tester SMS'}</span>
                  </button>
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={sendingWhatsAppTest || sendingTest}
                    onClick={handleSendTestWhatsApp}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap"
                  >
                    <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{sendingWhatsAppTest ? 'WA...' : 'Tester WA'}</span>
                  </button>
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={handleSendTestCall}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-800 hover:bg-slate-900 px-3 py-2 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    <span>Tester Appel</span>
                  </button>
                </div>
              </div>

              {testResult && (
                <div
                  className={`rounded-lg border p-3 space-y-1.5 ${
                    testResult.delivered
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 font-semibold ${
                        testResult.delivered
                          ? 'text-emerald-800 dark:text-emerald-300'
                          : 'text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {testResult.delivered
                          ? `${testResult.channel} exécuté (${testResult.mode}) vers ${testResult.phone}`
                          : `Test ${testResult.channel} prêt (${testResult.mode}) pour ${testResult.phone}`}
                      </span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                      {testResult.sentAt} · {testResult.segments} seg.
                      {testResult.providerId ? ` · Réf ${testResult.providerId}` : ''}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-800 dark:text-slate-200 leading-relaxed">
                    {testResult.message}
                  </p>
                  {testResult.detail && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300">
                      {testResult.detail}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    {testResult.waUrl && (
                      <a
                        href={testResult.waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span>Ouvrir le lien WhatsApp généré (wa.me)</span>
                      </a>
                    )}
                    {testResult.smsUri && (
                      <a
                        href={testResult.smsUri}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" />
                        <span>Ouvrir l&apos;application Messages (sms:)</span>
                      </a>
                    )}
                    {testResult.telUri && (
                      <a
                        href={testResult.telUri}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 hover:underline"
                      >
                        <Phone className="h-3 w-3 shrink-0" />
                        <span>Composer l&apos;appel téléphonique (tel:)</span>
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 4. Configuration Twilio & Meta WhatsApp Business Cloud API (Variables serveur sécurisées) */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Passerelles Opérateur : Twilio SMS &amp; Meta WhatsApp Cloud API
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Par sécurité, vos jetons et secrets API sont conservés uniquement côté serveur.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={verifyingGateways}
                  onClick={() => void handleVerifyGateways()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${verifyingGateways ? 'animate-spin' : ''}`} />
                  <span>{verifyingGateways ? 'Vérification...' : 'Vérifier Twilio & Meta'}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Twilio Checklist */}
                <div className="min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      1. Twilio SMS
                    </span>
                    <span
                      className={`text-[11px] font-semibold shrink-0 ${
                        systemHealth?.smsGateway.provider === 'twilio'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {systemHealth?.smsGateway.provider === 'twilio'
                        ? 'Actif côté serveur'
                        : 'En attente de clés'}
                    </span>
                  </div>
                  <div className="space-y-1.5 text-[11px]">
                    {[
                      {
                        key: 'TWILIO_ACCOUNT_SID',
                        ok: Boolean(systemHealth?.smsGateway.envChecklist?.accountSid),
                        note: 'ACxxxxxxxx...',
                      },
                      {
                        key: 'TWILIO_AUTH_TOKEN',
                        ok: Boolean(systemHealth?.smsGateway.envChecklist?.authToken),
                        note: 'Secret Twilio',
                      },
                      {
                        key: 'TWILIO_FROM_NUMBER',
                        ok: Boolean(systemHealth?.smsGateway.envChecklist?.senderNumberOrService),
                        note: '+212... ou SID',
                      },
                    ].map((item) => (
                      <div key={item.key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 min-w-0">
                        <code className="font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
                          {item.key}
                        </code>
                        <span
                          className={`text-[10px] font-medium text-right break-words min-w-0 ${
                            item.ok
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {item.ok ? '✓ Configurée' : `Manquante (${item.note})`}
                        </span>
                      </div>
                    ))}
                  </div>
                  {gatewayVerifyReport?.twilio && (
                    <p
                      className={`text-[11px] pt-1 border-t border-slate-200/70 dark:border-slate-700/60 break-words ${
                        gatewayVerifyReport.twilio.reachable
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {gatewayVerifyReport.twilio.reachable
                        ? `Connecté : ${gatewayVerifyReport.twilio.accountName} (${gatewayVerifyReport.twilio.accountStatus} · ${gatewayVerifyReport.twilio.accountType})`
                        : gatewayVerifyReport.twilio.error ||
                          'Ajoutez vos 3 variables Twilio dans Secrets puis cliquez sur Vérifier.'}
                    </p>
                  )}
                </div>

                {/* Meta WhatsApp Checklist */}
                <div className="min-w-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      2. Meta WhatsApp Cloud API
                    </span>
                    <span
                      className={`text-[11px] font-semibold shrink-0 ${
                        systemHealth?.whatsappGateway?.provider === 'whatsapp_cloud_api'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {systemHealth?.whatsappGateway?.provider === 'whatsapp_cloud_api'
                        ? 'Actif côté serveur'
                        : 'En attente de clés'}
                    </span>
                  </div>
                  <div className="space-y-1.5 text-[11px]">
                    {[
                      {
                        key: 'WHATSAPP_BUSINESS_TOKEN',
                        ok: Boolean(systemHealth?.whatsappGateway?.envChecklist?.accessToken),
                        note: 'Token Meta',
                      },
                      {
                        key: 'WHATSAPP_PHONE_NUMBER_ID',
                        ok: Boolean(systemHealth?.whatsappGateway?.envChecklist?.phoneNumberId),
                        note: 'ID numérique (~15 chiffres)',
                      },
                      {
                        key: 'WHATSAPP_TEMPLATE_NAME',
                        ok: Boolean(systemHealth?.whatsappGateway?.envChecklist?.templateName),
                        note: 'Optionnel (ex. hello_world)',
                      },
                      {
                        key: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
                        ok: Boolean(systemHealth?.whatsappGateway?.envChecklist?.webhookVerifyToken),
                        note: 'Optionnel (Webhook)',
                      },
                    ].map((item) => (
                      <div key={item.key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 min-w-0">
                        <code className="font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
                          {item.key}
                        </code>
                        <span
                          className={`text-[10px] font-medium text-right break-words min-w-0 ${
                            item.ok
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {item.ok ? '✓ Configurée' : item.note}
                        </span>
                      </div>
                    ))}
                  </div>
                  {gatewayVerifyReport?.metaWhatsApp && (
                    <p
                      className={`text-[11px] pt-1 border-t border-slate-200/70 dark:border-slate-700/60 break-words ${
                        gatewayVerifyReport.metaWhatsApp.reachable
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {gatewayVerifyReport.metaWhatsApp.reachable
                        ? `Connecté : ${gatewayVerifyReport.metaWhatsApp.verifiedName} (${gatewayVerifyReport.metaWhatsApp.displayPhoneNumber || 'numéro vérifié'})`
                        : gatewayVerifyReport.metaWhatsApp.error ||
                          'Ajoutez WHATSAPP_BUSINESS_TOKEN et WHATSAPP_PHONE_NUMBER_ID ci-dessus ou dans Secrets.'}
                    </p>
                  )}
                </div>
              </div>

              {typeof window !== 'undefined' && (() => {
                const isPrivateDevPreview = window.location.origin.includes('://ais-dev-');
                const publicUrlForMeta = isPrivateDevPreview
                  ? window.location.origin.replace('://ais-dev-', '://ais-pre-')
                  : window.location.origin;
                const publicWebhookUrl = `${publicUrlForMeta}/api/whatsapp/webhook`;
                return (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 px-3 py-2.5 space-y-1.5 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          URL publique Callback Webhook Meta WhatsApp :{' '}
                        </span>
                        <code className="font-mono text-[10px] text-slate-700 dark:text-slate-200 break-all">
                          {publicWebhookUrl}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(publicWebhookUrl).then(() => {
                            showToast('URL publique Webhook Meta copiée.', 'success');
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 shrink-0"
                      >
                        <Copy className="h-3 w-3" />
                        <span>Copier URL publique</span>
                      </button>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {isPrivateDevPreview
                        ? "L’URL privée ais-dev-... est protégée par connexion Google et bloquée pour Meta : publiez/partagez l’application (bouton Share) pour activer l’URL publique ais-pre-... ci-dessus. Note : l’envoi sortant SMS (Twilio) et WhatsApp (Meta) fonctionne sans Webhook."
                        : "Note : le Webhook est optionnel et sert uniquement à recevoir les accusés/réponses entrants depuis Meta."}
                    </p>
                  </div>
                );
              })()}
            </div>

            {/* 5. Envoi groupé des rappels dus */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium text-slate-900 dark:text-slate-100">
                  File des rappels automatiques ({form.smsHoursBefore}h avant RDV)
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {dueSmsAppointments.length === 0
                    ? 'Aucun rendez-vous en attente de rappel dans cette fenêtre.'
                    : `${dueSmsAppointments.length} rendez-vous éligible${dueSmsAppointments.length > 1 ? 's' : ''} prêt${dueSmsAppointments.length > 1 ? 's' : ''} pour l'envoi.`}
                </p>
              </div>
              <button
                type="button"
                disabled={sendingNow}
                onClick={handleTriggerSmsNow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 dark:border-sky-800 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {sendingNow
                    ? 'Envoi en cours...'
                    : `Envoyer rappels dus (${dueSmsAppointments.length})`}
                </span>
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 self-center">
            {activeTab === 'general'
              ? "Les paramètres fiscaux et horaires s'appliquent à l'ensemble du cabinet."
              : "Les modèles de rappel et l'identifiant Meta s'appliquent aux prochains envois."}
          </span>
          <button
            type="submit"
            disabled={savingSettings}
            className="rounded-lg bg-sky-600 px-5 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
          >
            {savingSettings ? 'Enregistrement...' : 'Enregistrer les paramètres'}
          </button>
        </div>
      </form>
      )}

      {/* Affichage & Espace de travail (Plein écran) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-sky-50 dark:bg-sky-950/60 p-2 text-[#1598C7] dark:text-sky-400 shrink-0">
              <Monitor className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                Affichage &amp; Espace de travail (Plein écran)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                Maximisez la surface utile sur tablette et PC en masquant les barres du navigateur et en étendant l'espace de travail sur toute la largeur de l'écran.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-pressed={isFullscreen}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 font-medium transition-colors whitespace-nowrap shrink-0 ${
              isFullscreen
                ? 'bg-[#163B63] dark:bg-sky-600 text-white hover:bg-[#0F2C4C] dark:hover:bg-sky-500'
                : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Quitter le mode Plein écran</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Activer le mode Plein écran</span>
              </>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            État actuel :{' '}
            <strong
              className={
                isFullscreen
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-700 dark:text-slate-300'
              }
            >
              {isNativeFullscreen
                ? 'Plein écran natif actif'
                : isExpanded
                ? 'Espace de travail pleine largeur actif'
                : 'Mode standard (largeur encadrée)'}
            </strong>
          </span>
          <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={isExpanded}
              onChange={toggleExpanded}
              className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <span>Toujours maximiser la largeur de l'espace de travail</span>
          </label>
        </div>
      </div>

      {/* Console de Connectivité & Diagnostic des Consoles */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/60 p-2 text-emerald-700 dark:text-emerald-400 shrink-0">
              <Activity className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-semibold text-slate-900 dark:text-slate-100">
                Console de Connectivité &amp; Passerelles Serveur
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                État en direct de votre base Firestore, du serveur API backend et de la passerelle d'envoi SMS.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={checkingDiagnostics}
            onClick={() => void runFullDiagnostics(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingDiagnostics ? 'animate-spin' : ''}`} />
            <span>{checkingDiagnostics ? 'Test en cours...' : 'Tester les consoles'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Base Firestore Cloud</p>
            <p className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                {firestoreCheck
                  ? firestoreCheck.ok
                    ? `Connectée (${firestoreCheck.latencyMs} ms)`
                    : 'Hors ligne / Erreur'
                  : systemHealth?.firebase.configured
                  ? 'Configurée & active'
                  : 'Vérification requise'}
              </span>
            </p>
            {systemHealth?.firebase.projectId && (
              <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {systemHealth.firebase.projectId}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">API WhatsApp Business</p>
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              {systemHealth?.whatsappGateway?.configured
                ? `Connectée (${systemHealth.whatsappGateway.provider === 'whatsapp_cloud_api' ? 'Meta Cloud' : 'Webhook'})`
                : 'Prête · Lien direct'}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {systemHealth?.whatsappGateway?.senderLabel ||
                'Ajoutez WHATSAPP_BUSINESS_TOKEN et WHATSAPP_PHONE_NUMBER_ID dans Secrets.'}
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Passerelle SMS Opérateur</p>
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              {systemHealth?.smsGateway.configured
                ? `Connectée (${systemHealth.smsGateway.provider})`
                : 'Prête · Mode Test'}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
              {systemHealth?.smsGateway.senderLabel ||
                'Ajoutez TWILIO_* ou SMS_WEBHOOK_URL dans Secrets pour expédier en réel.'}
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Hors-ligne &amp; Mobile (PWA)</p>
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              {typeof navigator !== 'undefined' && 'serviceWorker' in navigator
                ? 'Service Worker actif'
                : 'Navigateur standard'}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              Compatible Windows, Mac, iOS &amp; Android
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
