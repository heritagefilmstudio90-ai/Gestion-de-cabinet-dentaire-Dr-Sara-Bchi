import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateLoginIdentifier,
  normalizeLoginIdentifier,
  formatStaffDisplayLogin,
  generateSecurePassword,
} from '../src/lib/authIdentifier';
import {
  formatMAD,
  todayISO,
  addDaysISO,
  formatDateFR,
  normalizeSearchText,
  matchesSearchTokens,
} from '../src/lib/formatters';
import {
  normalizePhoneDigitsForWhatsApp,
  normalizePhoneForTelUri,
  buildWhatsAppUrl,
  buildSmsUri,
  buildTelUri,
  formatSmsReminderMessage,
  isAppointmentDueForSmsReminder,
  buildRecallSmsNotes,
  stripRecallAppointmentTag,
} from '../src/lib/smsReminders';
import {
  CABINET_CSV_FILES,
  parseCsvRfc4180,
  parseFrDateToIso,
  buildCsvCollections,
} from '../src/lib/cabinetCsvData';
import { buildZipBlob } from '../src/lib/macInstaller';
import {
  DEFAULT_STANDALONE_HOSTING_URL,
  getRuntimeIndependenceInfo,
  sanitizeApiBaseUrl,
} from '../src/lib/smsGateway';
import { canAccessSection, getPermissionsForRole } from '../src/types/dental';
import {
  buildHierarchicalActRows,
  canAssignParentAct,
  getEligibleParentActs,
  type ActHierarchyItem,
} from '../src/lib/clinicalActsHierarchy';
import {
  computePaymentReconciliation,
  validatePaymentEditAmount,
} from '../src/lib/paymentReconciliation';
import {
  buildUnifiedPatientActs,
  computePatientFinancialSummary,
  type PatientFinancialSummary,
} from '../src/lib/patientFinancials';
import {
  classifyTargetUrlStatus,
  normalizeInstallOrigin,
  resolveQrAndInstallTarget,
} from '../src/lib/pwaInstallHelpers';
import {
  computeDirectoryPaymentStats,
  extractTimestampSignature,
  filterDirectoryPatients,
  mergeSyncedPatients,
  resolvePatientPaymentStatus,
} from '../src/lib/patientDirectoryFilters';
import type {
  ClinicalNote,
  Invoice,
  Patient,
  PatientClinicalAct,
  Payment,
} from '../src/types/dental';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('1. Authentification normale (login & email) + génération de mot de passe', () => {
  assert.equal(validateLoginIdentifier(''), "Veuillez saisir un identifiant (login) ou une adresse email.");
  assert.equal(validateLoginIdentifier('ab'), "L'identifiant doit contenir au moins 3 caractères.");
  assert.equal(validateLoginIdentifier('dr.sara_bchi'), null);
  assert.equal(validateLoginIdentifier('sara@cabinet.ma'), null);

  const local = normalizeLoginIdentifier('  Dr.Sara_Bchi  ');
  assert.equal(local.isLocalLogin, true);
  assert.equal(local.displayLogin, 'dr.sara_bchi');
  assert.equal(local.authEmail, 'dr.sara_bchi@dentaflow.local');

  const email = normalizeLoginIdentifier('contact@example.ma');
  assert.equal(email.isLocalLogin, false);
  assert.equal(email.authEmail, 'contact@example.ma');

  assert.equal(
    formatStaffDisplayLogin({ email: 'sec.accueil@dentaflow.local' }),
    'sec.accueil'
  );

  const pwd = generateSecurePassword(12);
  assert.equal(pwd.length, 12);
  assert.match(pwd, /[A-Z]/);
  assert.match(pwd, /[a-z]/);
  assert.match(pwd, /[0-9]/);
});

test('2. Recherche rapide & dossier patient insensible aux accents et ordre libre', () => {
  assert.equal(normalizeSearchText('El-Âmrani Sàra'), 'el amrani sara');
  assert.equal(matchesSearchTokens('BENJELLOUN Mohammed · 0612345678', 'mohammed benjelloun'), true);
  assert.equal(matchesSearchTokens('Aït Brahim Yassîne', 'yassine ait'), true);
  assert.equal(matchesSearchTokens('Aït Brahim Yassîne', 'yassine casablanca'), false);
});

test('3. Formatage financier MAD, dates FR/ISO & arithmétique calendrier', () => {
  assert.equal(addDaysISO('2026-02-28', 1), '2026-03-01');
  assert.equal(addDaysISO('2026-01-01', -1), '2025-12-31');
  assert.match(todayISO(), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(formatDateFR('2026-05-14').includes('2026'));
  assert.equal(parseFrDateToIso('14/05/2026'), '2026-05-14');
  assert.ok(formatMAD(1500).includes('MAD'));
});

test('4. Communications WhatsApp, SMS & Rappels automatiques', () => {
  assert.equal(normalizePhoneDigitsForWhatsApp('06 12-34.56.78'), '212612345678');
  assert.equal(normalizePhoneForTelUri('0532101351'), '+212532101351');
  assert.equal(buildTelUri('0612345678'), 'tel:+212612345678');
  assert.match(buildSmsUri('0612345678', 'Rappel RDV') || '', /^sms:\+212612345678\?body=/);
  assert.match(buildWhatsAppUrl('0612345678', 'Bonjour') || '', /^https:\/\/wa\.me\/212612345678\?text=/);

  const msg = formatSmsReminderMessage(
    'Bonjour {patient}, RDV le {date} à {heure} pour {acte}',
    {
      patientName: 'Amine Alami',
      date: '2026-06-10',
      startTime: '10:30',
      actType: 'Détartrage',
      practitionerName: 'Dr. Sara Bchi',
    }
  );
  assert.ok(msg.includes('Amine Alami'));
  assert.ok(msg.includes('10:30'));
  assert.ok(msg.includes('Détartrage'));

  const now = new Date('2026-06-10T08:00:00');
  assert.equal(
    isAppointmentDueForSmsReminder(
      {
        id: 'a1',
        patientId: 'p1',
        patientName: 'Test',
        practitionerId: 'u1',
        practitionerName: 'Dr. Sara',
        date: '2026-06-10',
        startTime: '14:00',
        durationMinutes: 30,
        actType: 'Soin',
        chair: 'Fauteuil 1',
        status: 'Confirmé',
        isUrgent: false,
        createdBy: 'u1',
      },
      24,
      now
    ),
    true
  );

  const tagged = buildRecallSmsNotes('apt_42', 'Rappel confirmé');
  assert.equal(stripRecallAppointmentTag(tagged), 'Rappel confirmé');
});

test('5. Intégrité complète des 11 archives CSV & réconciliation comptable', () => {
  const loadCsv = (relUrl: string) =>
    fs.readFileSync(path.join(ROOT, 'public', relUrl.replace(/^\/+/, '')), 'utf8');

  const bundle = buildCsvCollections(
    {
      patients: loadCsv(CABINET_CSV_FILES.patients),
      actes: loadCsv(CABINET_CSV_FILES.actes),
      devis: loadCsv(CABINET_CSV_FILES.devis),
      factures: loadCsv(CABINET_CSV_FILES.factures),
      paiements: loadCsv(CABINET_CSV_FILES.paiements),
      charges: loadCsv(CABINET_CSV_FILES.charges),
      certificats: loadCsv(CABINET_CSV_FILES.certificats),
      feuillesDeSoins: loadCsv(CABINET_CSV_FILES.feuillesDeSoins),
      notesHonoraires: loadCsv(CABINET_CSV_FILES.notesHonoraires),
      ordonnances: loadCsv(CABINET_CSV_FILES.ordonnances),
      protheses: loadCsv(CABINET_CSV_FILES.protheses),
    },
    'csv_dr_sara_bchi'
  );

  const totalRecords =
    bundle.patients.length +
    bundle.clinicalActs.length +
    bundle.treatmentPlans.length +
    bundle.invoices.length +
    bundle.payments.length +
    bundle.expenses.length +
    bundle.medicalDocuments.length +
    bundle.labOrders.length;

  assert.ok(bundle.patients.length > 0);
  assert.ok(bundle.clinicalActs.length > 0);
  assert.ok(bundle.invoices.length > 0);
  assert.ok(totalRecords >= 2800, `Attendu >=2800 enregistrements, trouvé ${totalRecords}`);

  // Vérification de non-divergence entre factures CSV réconciliées et remainingDue patient
  const csvDueSum = bundle.invoices.reduce(
    (s, inv) => s + Math.max(0, Number(inv.patientShare || 0) - Number(inv.paidAmount || 0)),
    0
  );
  const patientDueSum = bundle.patients.reduce(
    (s, p) => s + Math.max(0, Number(p.remainingDue || 0)),
    0
  );
  assert.ok(csvDueSum <= patientDueSum + 1e-6);

  const sampleParsed = parseCsvRfc4180('col1,col2\n"Bonjour, ""test""",42\n');
  assert.equal(sampleParsed.length, 1);
  assert.equal(sampleParsed[0].col1, 'Bonjour, "test"');
});

test('6. Matrice RBAC multi-rôles (Titulaire, Collaborateur, Secrétaire, Assistant)', () => {
  const tit = getPermissionsForRole('titulaire');
  const sec = getPermissionsForRole('secretaire');
  const col = getPermissionsForRole('collaborateur');
  const ast = getPermissionsForRole('assistant');

  assert.equal(tit.canManageStaffAndSettings, true);
  assert.equal(sec.canCreateInvoicesAndPayments, true);
  assert.equal(sec.canManageStaffAndSettings, false);
  assert.equal(col.canEditOdontogramAndNotes, true);
  assert.equal(col.canManageStaffAndSettings, false);
  assert.equal(ast.canViewFinancialTotals, false);
  assert.equal(ast.canManageRecalls, false);

  assert.equal(canAccessSection('titulaire', 'settings'), true);
  assert.equal(canAccessSection('secretaire', 'settings'), false);
  assert.equal(canAccessSection('assistant', 'invoices'), false);
  assert.equal(canAccessSection('collaborateur', 'patients'), true);
});

test('7. Générateur ZIP binaire multi-plateforme (Windows / Mac installateur)', async () => {
  const blob = buildZipBlob([
    { name: 'DentaFlow/README.txt', data: 'Cabinet Dentaire Dr. Sara Bchi' },
    { name: 'DentaFlow/launch.command', data: '#!/bin/sh\necho ok\n', executable: true },
  ]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Vérifier signature Local File Header PK\x03\x04 et EOCD PK\x05\x06
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  const eocdOffset = bytes.length - 22;
  assert.equal(bytes[eocdOffset], 0x50);
  assert.equal(bytes[eocdOffset + 1], 0x4b);
  assert.equal(bytes[eocdOffset + 2], 0x05);
  assert.equal(bytes[eocdOffset + 3], 0x06);
});

test('8. Indépendance Google AI Studio & validation URL serveur autonome', () => {
  assert.equal(
    sanitizeApiBaseUrl('https://gen-lang-client-0256158545.web.app/api/test'),
    'https://gen-lang-client-0256158545.web.app'
  );
  assert.equal(sanitizeApiBaseUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeApiBaseUrl('ftp://invalid.example'), '');
  assert.equal(sanitizeApiBaseUrl('   '), '');

  const info = getRuntimeIndependenceInfo();
  assert.equal(info.firebaseHostingUrl, DEFAULT_STANDALONE_HOSTING_URL);
  assert.equal(info.isStandaloneHost, true);
});

test('9. Hiérarchie des sous-actes cliniques (rattachement, anti-cycle, cumuls & filtres)', () => {
  const sampleActs: ActHierarchyItem[] = [
    {
      id: 'act_root_1',
      parentActId: '',
      date: '2026-06-10',
      actName: 'Couronne zircone',
      tooth: '36',
      price: 3000,
      receivedAmount: 2000,
      remainingAmount: 1000,
    },
    {
      id: 'act_sub_1',
      parentActId: 'act_root_1',
      date: '2026-06-15',
      actName: 'Essayage chape',
      tooth: '36',
      price: 500,
      receivedAmount: 500,
      remainingAmount: 0,
    },
    {
      id: 'act_sub_2',
      parentActId: 'act_root_1',
      date: '2026-06-12',
      actName: 'Dévitalisation préalable',
      tooth: '36',
      price: 700,
      receivedAmount: 200,
      remainingAmount: 500,
    },
    {
      id: 'csv_act_root_2',
      parentActId: '',
      date: '2026-06-05',
      actName: 'Détartrage complet',
      tooth: '',
      price: 400,
      receivedAmount: 400,
      remainingAmount: 0,
    },
  ];

  // Regroupement parent -> sous-actes (tri chronologique des sous-actes) & cumul financier
  const rows = buildHierarchicalActRows(sampleActs, sampleActs);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].act.id, 'act_root_1');
  assert.equal(rows[0].isSubAct, false);
  assert.equal(rows[0].subActsCount, 2);
  assert.equal(rows[0].groupTotals.totalPrice, 4200);
  assert.equal(rows[0].groupTotals.totalReceived, 2700);
  assert.equal(rows[0].groupTotals.totalRemaining, 1500);

  assert.equal(rows[1].act.id, 'act_sub_2');
  assert.equal(rows[1].isSubAct, true);
  assert.equal(rows[1].isOrphanSubAct, false);
  assert.equal(rows[2].act.id, 'act_sub_1');
  assert.equal(rows[2].isSubAct, true);
  assert.equal(rows[3].act.id, 'csv_act_root_2');
  assert.equal(rows[3].subActsCount, 0);

  // Filtrage conservant les sous-actes même si le parent est masqué par un filtre
  const filteredOnlySub = buildHierarchicalActRows([sampleActs[1]], sampleActs);
  assert.equal(filteredOnlySub.length, 1);
  assert.equal(filteredOnlySub[0].isSubAct, true);
  assert.equal(filteredOnlySub[0].isOrphanSubAct, true);
  assert.equal(filteredOnlySub[0].parentAct?.id, 'act_root_1');

  // Règles anti-cycle et hiérarchie claire sur 2 niveaux
  assert.equal(canAssignParentAct('act_root_1', 'csv_act_root_2', sampleActs), true);
  assert.equal(canAssignParentAct('act_root_1', 'act_root_1', sampleActs), false);
  assert.equal(canAssignParentAct('act_sub_1', 'csv_act_root_2', sampleActs), false);
  assert.equal(canAssignParentAct('csv_act_root_2', 'act_root_1', sampleActs), false);

  assert.deepEqual(
    getEligibleParentActs('act_root_1', sampleActs).map((a) => a.id),
    []
  );
  assert.deepEqual(
    getEligibleParentActs('csv_act_root_2', sampleActs).map((a) => a.id),
    ['act_root_1']
  );
});

test('10. Modification de paiement sur dossier patient & réconciliation facture/acte/plan', () => {
  assert.equal(validatePaymentEditAmount(0, 500), 'Veuillez saisir un montant différent de 0 MAD.');
  assert.equal(validatePaymentEditAmount(-100, 500), 'Le montant encaissé doit être strictement positif.');
  assert.equal(validatePaymentEditAmount(350, 500), null);

  const baseInvoice: Invoice = {
    id: 'inv_1',
    invoiceNumber: 'FAC-2026-001',
    patientId: 'pat_1',
    patientName: 'Test Patient',
    practitionerId: 'u_titulaire',
    practitionerName: 'Dr. Sara Bchi',
    planId: 'plan_1',
    actId: 'act_1',
    issueDate: '2026-06-01',
    dueDate: '2026-06-16',
    items: [
      {
        actCode: 'CRN',
        actName: 'Couronne zircone',
        tooth: '36',
        quantity: 1,
        unitPrice: 3000,
        total: 3000,
      },
    ],
    totalAmount: 3000,
    insuranceType: 'AMO',
    insuranceShare: 1000,
    patientShare: 2000,
    paidAmount: 2000,
    insurancePaidAmount: 1000,
    status: 'Payée',
    insuranceClaimStatus: 'Remboursée',
    createdBy: 'u_titulaire',
  };

  const basePayment: Payment = {
    id: 'pay_1',
    receiptNumber: 'REC-2026-010',
    invoiceId: 'inv_1',
    patientId: 'pat_1',
    patientName: 'Test Patient',
    practitionerId: 'u_titulaire',
    date: '2026-06-05',
    amount: 2000,
    method: 'Chèque',
    payerType: 'Patient',
    isAdvance: false,
    chequeNumber: 'CHQ-7788',
    bankName: 'Attijariwafa',
    chequeDepositDate: '2026-06-06',
    actIdRef: 'act_1',
    actFees: 3000,
    remainingBalance: 0,
    createdBy: 'u_titulaire',
  };

  // Baisse de montant (2000 -> 1200) & passage en Espèces : réouverture facture/acte/plan et nettoyage chèque
  const lowered = computePaymentReconciliation({
    oldPayment: basePayment,
    input: {
      amount: 1200,
      method: 'Espèces',
      payerType: 'Patient',
      isAdvance: true,
      date: '2026-06-07',
      chequeNumber: 'CHQ-7788',
      bankName: 'Attijariwafa',
      chequeDepositDate: '2026-06-06',
      notes: 'Correction saisie espèces',
    },
    linkedInvoice: baseInvoice,
    linkedAct: { id: 'act_1', price: 3000, receivedAmount: 3000, status: 'Fini', source: 'note' },
    linkedPlanStatus: 'Terminé',
  });

  assert.equal(lowered.paymentPatch.amount, 1200);
  assert.equal(lowered.paymentPatch.chequeNumber, '');
  assert.equal(lowered.paymentPatch.bankName, '');
  assert.equal(lowered.paymentPatch.isAdvance, true);
  assert.equal(lowered.paymentPatch.remainingBalance, 800);
  assert.equal(lowered.invoicePatch?.paidAmount, 1200);
  assert.equal(lowered.invoicePatch?.insurancePaidAmount, 1000);
  assert.equal(lowered.invoicePatch?.status, 'Partiellement payée');
  assert.equal(lowered.nextActReceived, 2200);
  assert.equal(lowered.nextActRemaining, 800);
  assert.equal(lowered.nextActStatus, 'En cours');
  assert.equal(lowered.nextPlanStatus, 'En cours');

  // Bascule Patient -> Mutuelle sur une facture partiellement payée
  const patientOnlyInv: Invoice = {
    ...baseInvoice,
    paidAmount: 1000,
    insurancePaidAmount: 0,
    status: 'Partiellement payée',
    insuranceClaimStatus: 'Dossier déposé',
  };
  const switchedToMutuelle = computePaymentReconciliation({
    oldPayment: { ...basePayment, amount: 1000, payerType: 'Patient', method: 'Virement' },
    input: {
      amount: 1000,
      method: 'Virement',
      payerType: 'Mutuelle',
      isAdvance: false,
      date: '2026-06-08',
      chequeNumber: '',
      bankName: '',
      chequeDepositDate: '',
      notes: 'Remboursement mutuelle',
    },
    linkedInvoice: patientOnlyInv,
    linkedAct: { id: 'act_1', price: 3000, receivedAmount: 1000, status: 'En cours', source: 'note' },
  });

  assert.equal(switchedToMutuelle.invoicePatch?.paidAmount, 0);
  assert.equal(switchedToMutuelle.invoicePatch?.insurancePaidAmount, 1000);
  assert.equal(switchedToMutuelle.invoicePatch?.insuranceClaimStatus, 'Remboursée');
  assert.equal(switchedToMutuelle.nextActReceived, 1000);
  assert.equal(switchedToMutuelle.nextActRemaining, 2000);
});

test('11. Réconciliation unifiée des montants patient (En-tête = Fil d’Actes = Répertoire = Historique)', () => {
  const makePatient = (overrides: Partial<Patient> = {}): Patient => ({
    id: 'csv_pat_417',
    fileNumber: '417',
    firstName: 'Samy Cherif',
    lastName: 'Alami',
    fullName: 'Alami Samy cherif',
    phone: '+212774739498',
    insuranceType: 'Aucune',
    coverageRate: 0,
    hasCriticalAlert: false,
    assignedPractitionerId: 'u_titulaire',
    dentitionMode: 'adulte',
    odontogram: {},
    active: true,
    createdBy: 'u_titulaire',
    totalBilled: 1700,
    remainingDue: 0,
    isCsvArchive: true,
    ...overrides,
  });

  // Scénario 1 : Patient CSV (1700 MAD sur 5 actes CSV) + nouvel acte Firestore (300 MAD réglé) + 2 factures liées (600 MAD)
  // L'ancien totalBilled CSV restait figé à 1700 MAD alors que Fil d'Actes affichait 2000 MAD.
  const csvPatient = makePatient();
  const csvActs: PatientClinicalAct[] = [1, 2, 3, 4, 5].map((idx) => ({
    id: `csv_act_417_${idx}`,
    date: `2026-10-1${idx}`,
    patientId: 'csv_pat_417',
    patientFileNumber: '417',
    patientName: 'Alami Samy cherif',
    actName: 'Composite - Curetage',
    teeth: `${10 + idx}`,
    price: idx === 5 ? 500 : 300,
    receivedAmount: idx === 5 ? 500 : 300,
    remainingAmount: 0,
    practitionerId: 'u_titulaire',
    practitionerName: 'Dr. Sara Bchi',
    status: 'Fini',
    isCsvArchive: true,
  }));

  const firestoreNotes: ClinicalNote[] = [
    {
      id: 'note_new_417_6',
      patientId: 'csv_pat_417',
      date: '2026-10-28',
      realizationDate: '2026-10-29',
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      tooth: '27',
      actName: 'Composite - Curetage et obturation coronaire de cavité simple',
      amount: 300,
      paidAmount: 300,
      status: 'Fini',
      billed: false,
      createdBy: 'u_titulaire',
    },
  ];

  const linkedInvoices: Invoice[] = [
    {
      id: 'inv_417_1',
      invoiceNumber: 'FAC-417-1',
      patientId: 'csv_pat_417',
      patientName: 'Alami Samy cherif',
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      actId: 'csv_act_417_1',
      issueDate: '2026-10-11',
      dueDate: '2026-10-26',
      items: [],
      totalAmount: 300,
      insuranceType: 'Aucune',
      insuranceShare: 0,
      patientShare: 300,
      paidAmount: 300,
      insurancePaidAmount: 0,
      status: 'Payée',
      insuranceClaimStatus: 'Aucune',
      createdBy: 'u_titulaire',
    },
    {
      id: 'inv_417_2',
      invoiceNumber: 'FAC-417-2',
      patientId: 'csv_pat_417',
      patientName: 'Alami Samy cherif',
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      actId: 'csv_act_417_2',
      issueDate: '2026-10-12',
      dueDate: '2026-10-27',
      items: [],
      totalAmount: 300,
      insuranceType: 'Aucune',
      insuranceShare: 0,
      patientShare: 300,
      paidAmount: 300,
      insurancePaidAmount: 0,
      status: 'Payée',
      insuranceClaimStatus: 'Aucune',
      createdBy: 'u_titulaire',
    },
  ];

  const unified1 = buildUnifiedPatientActs({
    patient: csvPatient,
    clinicalNotes: firestoreNotes,
    csvClinicalActs: csvActs,
    invoices: linkedInvoices,
    payments: [],
  });
  const summary1 = computePatientFinancialSummary({
    patient: csvPatient,
    unifiedActs: unified1,
    invoices: linkedInvoices,
    payments: [],
  });

  assert.equal(unified1.length, 6);
  assert.equal(summary1.totalBilled, 2000);
  assert.equal(summary1.actsTotal, 2000);
  assert.equal(summary1.totalPaidAll, 2000);
  assert.equal(summary1.patientBalanceDue, 0);
  assert.equal(summary1.actsRemaining, 0);

  // Scénario 2 : Ajout d'un sous-acte impayé (450 MAD, 100 MAD encaissés) sans facture
  const notesWithSubAct: ClinicalNote[] = [
    ...firestoreNotes,
    {
      id: 'note_sub_417',
      patientId: 'csv_pat_417',
      parentActId: 'note_new_417_6',
      date: '2026-11-02',
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      tooth: '27',
      actName: 'Polissage complémentaire',
      amount: 450,
      paidAmount: 100,
      status: 'En cours',
      billed: false,
      createdBy: 'u_titulaire',
    },
  ];
  const unified2 = buildUnifiedPatientActs({
    patient: csvPatient,
    clinicalNotes: notesWithSubAct,
    csvClinicalActs: csvActs,
    invoices: linkedInvoices,
    payments: [],
  });
  const summary2 = computePatientFinancialSummary({
    patient: csvPatient,
    unifiedActs: unified2,
    invoices: linkedInvoices,
    payments: [],
  });
  assert.equal(summary2.totalBilled, 2450);
  assert.equal(summary2.actsTotal, 2450);
  assert.equal(summary2.totalPaidAll, 2100);
  assert.equal(summary2.patientBalanceDue, 350);
  assert.equal(summary2.actsRemaining, 350);
  assert.equal(summary2.unbilledActsRemaining, 350);

  // Scénario 3 : Patient CSV avec factures historiques csv_inv_* supérieures aux actes (ex: 6200 vs 2700)
  // + paiement live enregistré directement sur une facture csv_inv_* (sans actIdRef)
  const pat44 = makePatient({
    id: 'csv_pat_44',
    fileNumber: '44',
    fullName: 'RHRICH Ibtissam',
    totalBilled: 2700,
    remainingDue: 700,
  });
  const acts44: PatientClinicalAct[] = [
    {
      id: 'csv_act_44_1',
      date: '2026-09-01',
      patientId: 'csv_pat_44',
      patientFileNumber: '44',
      patientName: 'RHRICH Ibtissam',
      actName: 'Traitement global',
      price: 2700,
      receivedAmount: 2000,
      remainingAmount: 700,
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      status: 'En cours',
      isCsvArchive: true,
    },
  ];
  const csvInvoices44: Invoice[] = [
    {
      id: 'csv_inv_44_1',
      invoiceNumber: '2026-44',
      patientId: 'csv_pat_44',
      patientName: 'RHRICH Ibtissam',
      practitionerId: 'u_titulaire',
      practitionerName: 'Dr. Sara Bchi',
      issueDate: '2026-09-01',
      dueDate: '2026-09-15',
      items: [],
      totalAmount: 6200,
      insuranceType: 'Aucune',
      insuranceShare: 0,
      patientShare: 6200,
      paidAmount: 5500,
      insurancePaidAmount: 0,
      status: 'Partiellement payée',
      insuranceClaimStatus: 'Aucune',
      createdBy: 'u_titulaire',
    },
  ];
  const livePayAgainstCsvInv: Payment[] = [
    {
      id: 'pay_live_44_1',
      receiptNumber: 'REC-44-2',
      invoiceId: 'csv_inv_44_1',
      patientId: 'csv_pat_44',
      patientName: 'RHRICH Ibtissam',
      practitionerId: 'u_titulaire',
      date: '2026-10-01',
      amount: 500,
      method: 'Espèces',
      payerType: 'Patient',
      isAdvance: false,
      createdBy: 'u_titulaire',
    },
  ];
  const unified3 = buildUnifiedPatientActs({
    patient: pat44,
    clinicalNotes: [],
    csvClinicalActs: acts44,
    invoices: csvInvoices44,
    payments: livePayAgainstCsvInv,
  });
  const summary3 = computePatientFinancialSummary({
    patient: pat44,
    unifiedActs: unified3,
    invoices: csvInvoices44,
    payments: livePayAgainstCsvInv,
  });
  assert.equal(summary3.totalBilled, 2700);
  assert.equal(summary3.patientBalanceDue, 200);
  assert.equal(summary3.totalPaidAll, 2500);

  // Scénario 4 : Nouveau patient Firestore avec partage Mutuelle 70% + facture autonome
  const fsPat = makePatient({
    id: 'pat_fs_900',
    fileNumber: '900',
    fullName: 'Benali Nadia',
    insuranceType: 'AMO',
    coverageRate: 70,
    totalBilled: undefined,
    remainingDue: undefined,
    isCsvArchive: false,
  });
  const invMutuelle: Invoice = {
    id: 'inv_fs_900_1',
    invoiceNumber: 'FAC-900-1',
    patientId: 'pat_fs_900',
    patientName: 'Benali Nadia',
    practitionerId: 'u_titulaire',
    practitionerName: 'Dr. Sara Bchi',
    actId: 'note_fs_900_1',
    issueDate: '2026-11-10',
    dueDate: '2026-11-25',
    items: [],
    totalAmount: 1000,
    insuranceType: 'AMO',
    insuranceShare: 700,
    patientShare: 300,
    paidAmount: 200,
    insurancePaidAmount: 0,
    status: 'Partiellement payée',
    insuranceClaimStatus: 'Dossier déposé',
    createdBy: 'u_titulaire',
  };
  const invStandalone: Invoice = {
    id: 'inv_fs_900_standalone',
    invoiceNumber: 'FAC-900-2',
    patientId: 'pat_fs_900',
    patientName: 'Benali Nadia',
    practitionerId: 'u_titulaire',
    practitionerName: 'Dr. Sara Bchi',
    issueDate: '2026-11-11',
    dueDate: '2026-11-26',
    items: [],
    totalAmount: 500,
    insuranceType: 'AMO',
    insuranceShare: 350,
    patientShare: 150,
    paidAmount: 150,
    insurancePaidAmount: 350,
    status: 'Payée',
    insuranceClaimStatus: 'Remboursée',
    createdBy: 'u_titulaire',
  };
  const noteFs900: ClinicalNote = {
    id: 'note_fs_900_1',
    patientId: 'pat_fs_900',
    date: '2026-11-10',
    practitionerId: 'u_titulaire',
    practitionerName: 'Dr. Sara Bchi',
    actName: 'Couronne céramique',
    amount: 1000,
    paidAmount: 200,
    invoiceId: 'inv_fs_900_1',
    billed: true,
    createdBy: 'u_titulaire',
  };
  const unified4 = buildUnifiedPatientActs({
    patient: fsPat,
    clinicalNotes: [noteFs900],
    csvClinicalActs: [],
    invoices: [invMutuelle, invStandalone],
    payments: [],
  });
  const summary4 = computePatientFinancialSummary({
    patient: fsPat,
    unifiedActs: unified4,
    invoices: [invMutuelle, invStandalone],
    payments: [],
  });
  assert.equal(summary4.totalBilled, 1500);
  assert.equal(summary4.patientBalanceDue, 100);
  assert.equal(summary4.insuranceBalanceDue, 700);
  assert.equal(summary4.totalRemainingDue, 800);
  assert.equal(summary4.standaloneInvoicesCount, 1);
});

test('12. Résolution QR Code & Lien d’installation mobile (iOS / Android / Firebase Hosting)', () => {
  // Normalisation d'URL saisie sans protocole
  assert.equal(
    normalizeInstallOrigin('gen-lang-client-0256158545.web.app/cabinet', 'https://ais-dev-demo.run.app'),
    'https://gen-lang-client-0256158545.web.app'
  );

  // Priorité automatique à Firebase Hosting dès qu'il est déployé (200 OK)
  const autoTargetWhenFirebaseLive = resolveQrAndInstallTarget({
    currentOrigin: 'https://ais-dev-demo.run.app',
    userInput: 'https://ais-dev-demo.run.app',
    hasEditedUrl: false,
    isStandaloneHost: false,
    deployStatus: {
      currentUrl: 'https://ais-dev-demo.run.app',
      sharedUrl: 'https://ais-pre-demo.run.app',
      isSharedLive: false,
      sharedHttpStatus: 302,
      cookieCheckRequired: true,
      firebaseHostingUrl: 'https://gen-lang-client-0256158545.web.app',
      isFirebaseHostingLive: true,
      firebaseHttpStatus: 200,
    },
  });
  assert.equal(autoTargetWhenFirebaseLive, 'https://gen-lang-client-0256158545.web.app');

  // Détection exacte d'un lien privé ais-dev ou d'une URL Firebase 404 (ne jamais afficher un faux statut vert)
  assert.equal(
    classifyTargetUrlStatus({
      targetUrl: 'https://ais-dev-demo.run.app',
      deployStatus: null,
      checking: false,
      isStandaloneHost: false,
      currentOrigin: 'https://ais-dev-demo.run.app',
    }),
    'aistudio_dev_blocked'
  );

  assert.equal(
    classifyTargetUrlStatus({
      targetUrl: 'https://ais-pre-demo.run.app',
      deployStatus: {
        currentUrl: 'https://ais-dev-demo.run.app',
        sharedUrl: 'https://ais-pre-demo.run.app',
        isSharedLive: false,
        sharedHttpStatus: 302,
        redirectedToAuth: true,
        cookieCheckRequired: true,
      },
      checking: false,
      isStandaloneHost: false,
      currentOrigin: 'https://ais-dev-demo.run.app',
    }),
    'aistudio_cookie_gate'
  );

  assert.equal(
    classifyTargetUrlStatus({
      targetUrl: 'https://gen-lang-client-0256158545.web.app',
      deployStatus: {
        currentUrl: 'https://ais-dev-demo.run.app',
        sharedUrl: 'https://ais-pre-demo.run.app',
        isSharedLive: false,
        sharedHttpStatus: 302,
        firebaseHostingUrl: 'https://gen-lang-client-0256158545.web.app',
        isFirebaseHostingLive: false,
        firebaseHttpStatus: 404,
      },
      checking: false,
      isStandaloneHost: false,
      currentOrigin: 'https://ais-dev-demo.run.app',
    }),
    'firebase_not_deployed'
  );

  assert.equal(
    classifyTargetUrlStatus({
      targetUrl: 'https://gen-lang-client-0256158545.web.app',
      deployStatus: {
        currentUrl: 'https://ais-dev-demo.run.app',
        sharedUrl: 'https://ais-pre-demo.run.app',
        isSharedLive: false,
        sharedHttpStatus: 302,
        firebaseHostingUrl: 'https://gen-lang-client-0256158545.web.app',
        isFirebaseHostingLive: true,
        firebaseHttpStatus: 200,
      },
      checking: false,
      isStandaloneHost: false,
      currentOrigin: 'https://ais-dev-demo.run.app',
    }),
    'verified_live'
  );
});

test('13. Synchronisation multi-appareils patients & Filtrage Paiement non terminé / terminé + Appel direct', () => {
  const csvPatients: Patient[] = [
    {
      id: 'csv_pat_100',
      fileNumber: '100',
      firstName: 'Samy',
      lastName: 'Alami',
      fullName: 'Alami Samy',
      phone: '+212600112233',
      insuranceType: 'AMO',
      coverageRate: 70,
      hasCriticalAlert: false,
      assignedPractitionerId: 'prac_1',
      dentitionMode: 'adulte',
      odontogram: {},
      active: true,
      createdBy: 'prac_1',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'csv_pat_101',
      fileNumber: '101',
      firstName: 'Nadia',
      lastName: 'Berrada',
      fullName: 'Berrada Nadia',
      phone: '+212611223344',
      insuranceType: 'CNSS',
      coverageRate: 70,
      hasCriticalAlert: false,
      assignedPractitionerId: 'prac_1',
      dentitionMode: 'adulte',
      odontogram: {},
      active: true,
      createdBy: 'prac_1',
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'csv_pat_102',
      fileNumber: '102',
      firstName: 'Omar',
      lastName: 'Ziani',
      fullName: 'Ziani Omar',
      phone: '',
      insuranceType: 'Aucune',
      coverageRate: 0,
      hasCriticalAlert: false,
      assignedPractitionerId: 'prac_1',
      dentitionMode: 'adulte',
      odontogram: {},
      active: true,
      createdBy: 'prac_1',
      createdAt: null,
      updatedAt: null,
    },
  ];

  // Simulation d'une édition Firestore (prénom/nom mis à jour + soft-delete d'un autre dossier CSV sur un autre appareil)
  const fsPatients: Patient[] = [
    {
      ...csvPatients[0],
      firstName: 'Samy Cherif',
      lastName: 'Alami',
      fullName: undefined,
      updatedAt: { seconds: 1733200010, nanoseconds: 500 },
    },
    {
      ...csvPatients[2],
      active: false,
      updatedAt: { seconds: 1733200020, nanoseconds: 0 },
    },
  ];

  const syncedPatients = mergeSyncedPatients(csvPatients, fsPatients, []);
  assert.equal(syncedPatients.length, 2, 'Le patient CSV supprimé (active: false) doit disparaître sur tous les appareils');
  assert.equal(
    syncedPatients[0].fullName,
    'Samy Cherif Alami',
    'Le fullName du patient CSV édité doit être recalculé depuis Firestore'
  );

  // Signature timestamp Firestore pour ré-hydratation temps réel des clinicalNotes
  assert.equal(extractTimestampSignature({ seconds: 1733200010, nanoseconds: 500 }), '1733200010:500');
  assert.notEqual(
    extractTimestampSignature({ seconds: 1733200010, nanoseconds: 500 }),
    extractTimestampSignature({ seconds: 1733200099, nanoseconds: 0 })
  );

  // Résolution financière & filtrage paiement non terminé vs terminé
  const financialsMap = new Map<string, PatientFinancialSummary>([
    [
      'csv_pat_100',
      {
        totalBilled: 2000,
        totalPatientShare: 2000,
        totalInsuranceShare: 0,
        totalPatientPaid: 1200,
        totalInsurancePaid: 0,
        totalPaidAll: 1200,
        patientBalanceDue: 800,
        insuranceBalanceDue: 0,
        totalRemainingDue: 800,
        actsTotal: 2000,
        actsReceived: 1200,
        actsRemaining: 800,
        unbilledActsRemaining: 0,
        standaloneInvoicesCount: 0,
      },
    ],
    [
      'csv_pat_101',
      {
        totalBilled: 1500,
        totalPatientShare: 1500,
        totalInsuranceShare: 0,
        totalPatientPaid: 1500,
        totalInsurancePaid: 0,
        totalPaidAll: 1500,
        patientBalanceDue: 0,
        insuranceBalanceDue: 0,
        totalRemainingDue: 0,
        actsTotal: 1500,
        actsReceived: 1500,
        actsRemaining: 0,
        unbilledActsRemaining: 0,
        standaloneInvoicesCount: 0,
      },
    ],
  ]);

  assert.equal(resolvePatientPaymentStatus(syncedPatients[0], financialsMap).isUnpaid, true);
  assert.equal(resolvePatientPaymentStatus(syncedPatients[1], financialsMap).isPaid, true);

  const stats = computeDirectoryPaymentStats(syncedPatients, financialsMap);
  assert.equal(stats.totalCount, 2);
  assert.equal(stats.unpaidCount, 1);
  assert.equal(stats.paidCount, 1);
  assert.equal(stats.totalPatientBalanceDue, 800);

  const unpaidOnly = filterDirectoryPatients(
    syncedPatients,
    {
      searchQuery: '',
      insuranceFilter: 'all',
      ageGroupFilter: 'all',
      paymentStatusFilter: 'unpaid',
      canViewFinancialTotals: true,
    },
    financialsMap
  );
  assert.deepEqual(
    unpaidOnly.map((p) => p.id),
    ['csv_pat_100']
  );

  const paidOnly = filterDirectoryPatients(
    syncedPatients,
    {
      searchQuery: '',
      insuranceFilter: 'all',
      ageGroupFilter: 'all',
      paymentStatusFilter: 'paid',
      canViewFinancialTotals: true,
    },
    financialsMap
  );
  assert.deepEqual(
    paidOnly.map((p) => p.id),
    ['csv_pat_101']
  );

  // Garde RBAC : Assistant sans canViewFinancialTotals ne doit pas filtrer sur les montants
  const assistantScope = filterDirectoryPatients(
    syncedPatients,
    {
      searchQuery: '',
      insuranceFilter: 'all',
      ageGroupFilter: 'all',
      paymentStatusFilter: 'unpaid',
      canViewFinancialTotals: false,
    },
    financialsMap
  );
  assert.equal(assistantScope.length, 2);

  // Appel direct du patient en impayé
  assert.equal(buildTelUri(unpaidOnly[0].phone), 'tel:+212600112233');
  assert.equal(buildTelUri(''), null);
});




