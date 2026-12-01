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
import { canAccessSection, getPermissionsForRole } from '../src/types/dental';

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
