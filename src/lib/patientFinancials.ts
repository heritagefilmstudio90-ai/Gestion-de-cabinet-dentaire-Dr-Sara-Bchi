import {
  ClinicalNote,
  Invoice,
  Patient,
  PatientClinicalAct,
  Payment,
} from '../types/dental';

export interface UnifiedPatientAct {
  id: string;
  parentActId: string;
  source: 'note' | 'csv';
  isCsvOrigin: boolean;
  patientId: string;
  patientFileNumber: string;
  patientName: string;
  date: string;
  realizationDate: string;
  practitionerId: string;
  practitionerName: string;
  tooth: string;
  faces: string;
  actCode: string;
  actName: string;
  materials: string;
  report: string;
  price: number;
  receivedAmount: number;
  remainingAmount: number;
  status: string;
  billed: boolean;
  linkedInvoice: Invoice | null;
  createdBy: string;
}

export interface PatientFinancialSummary {
  totalBilled: number;
  totalPatientShare: number;
  totalInsuranceShare: number;
  totalPatientPaid: number;
  totalInsurancePaid: number;
  totalPaidAll: number;
  patientBalanceDue: number;
  insuranceBalanceDue: number;
  totalRemainingDue: number;
  actsTotal: number;
  actsReceived: number;
  actsRemaining: number;
  unbilledActsRemaining: number;
  standaloneInvoicesCount: number;
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function buildUnifiedPatientActs(params: {
  patient: Patient;
  clinicalNotes: ClinicalNote[];
  csvClinicalActs: PatientClinicalAct[];
  invoices: Invoice[];
  payments: Payment[];
  fallbackPractitionerId?: string;
}): UnifiedPatientAct[] {
  const {
    patient,
    clinicalNotes,
    csvClinicalActs,
    invoices,
    payments,
    fallbackPractitionerId = '',
  } = params;

  const patientInvoices = invoices.filter((inv) => inv.patientId === patient.id);
  const activePatInvoices = patientInvoices.filter((inv) => inv.status !== 'Annulée');
  const cancelledInvoiceIds = new Set(
    patientInvoices.filter((inv) => inv.status === 'Annulée').map((inv) => inv.id)
  );
  const patientPayments = payments.filter(
    (p) => p.patientId === patient.id && !cancelledInvoiceIds.has(p.invoiceId)
  );

  const noteIdSet = new Set(clinicalNotes.map((n) => n.id));
  const visibleCsvActs = csvClinicalActs.filter(
    (a) => a.patientId === patient.id && !noteIdSet.has(a.id)
  );

  const resolveLinkage = (
    actId: string,
    noteInvoiceId?: string,
    baseReceived = 0,
    price = 0
  ) => {
    const linkedInvoice =
      activePatInvoices.find(
        (inv) => (noteInvoiceId && inv.id === noteInvoiceId) || inv.actId === actId
      ) || null;
    const directPaysSum = patientPayments
      .filter(
        (p) =>
          p.actIdRef === actId || (linkedInvoice ? p.invoiceId === linkedInvoice.id : false)
      )
      .reduce((s, p) => s + Number(p.amount || 0), 0);
    const invPaidSum = linkedInvoice
      ? Number(linkedInvoice.paidAmount || 0) + Number(linkedInvoice.insurancePaidAmount || 0)
      : 0;
    const receivedAmount = roundCurrency(
      Math.max(0, baseReceived, directPaysSum, invPaidSum)
    );
    const remainingAmount = roundCurrency(Math.max(0, price - receivedAmount));
    return { linkedInvoice, receivedAmount, remainingAmount };
  };

  const patientLabel =
    patient.fullName || `${patient.firstName} ${patient.lastName}`.trim();

  const fromNotes: UnifiedPatientAct[] = clinicalNotes
    .filter((n) => n.patientId === patient.id)
    .map((n) => {
      const price = Math.max(0, Number(n.amount || 0));
      const { linkedInvoice, receivedAmount, remainingAmount } = resolveLinkage(
        n.id,
        n.invoiceId,
        Number(n.paidAmount || 0),
        price
      );
      const billed = Boolean(n.billed || linkedInvoice);
      const computedStatus =
        n.status ||
        (billed && remainingAmount <= 0 && price > 0
          ? 'Fini'
          : billed
          ? 'En cours'
          : 'En attente');
      return {
        id: n.id,
        parentActId: (n.parentActId || '').trim(),
        source: 'note' as const,
        isCsvOrigin: n.id.startsWith('csv_act_'),
        patientId: n.patientId,
        patientFileNumber: patient.fileNumber,
        patientName: patientLabel,
        date: n.date || '',
        realizationDate: n.realizationDate || '',
        practitionerId: n.practitionerId,
        practitionerName: n.practitionerName,
        tooth: n.tooth || '',
        faces: n.faces || '',
        actCode: n.actCode || '',
        actName: n.actName,
        materials: n.materials || '',
        report: n.report || '',
        price,
        receivedAmount,
        remainingAmount,
        status: computedStatus,
        billed,
        linkedInvoice,
        createdBy: n.createdBy,
      };
    });

  const fromCsv: UnifiedPatientAct[] = visibleCsvActs.map((act) => {
    const price = Math.max(0, Number(act.price || 0));
    const { linkedInvoice, receivedAmount, remainingAmount } = resolveLinkage(
      act.id,
      undefined,
      Number(act.receivedAmount || 0),
      price
    );
    return {
      id: act.id,
      parentActId: '',
      source: 'csv' as const,
      isCsvOrigin: true,
      patientId: act.patientId,
      patientFileNumber: act.patientFileNumber || patient.fileNumber,
      patientName: act.patientName || patientLabel,
      date: act.date || '',
      realizationDate: act.realizationDate || '',
      practitionerId: act.practitionerId,
      practitionerName: act.practitionerName,
      tooth: act.teeth || '',
      faces: '',
      actCode: '',
      actName: act.actName,
      materials: '',
      report: '',
      price,
      receivedAmount,
      remainingAmount,
      status: act.status || 'En attente',
      billed: Boolean(linkedInvoice),
      linkedInvoice,
      createdBy: act.practitionerId || fallbackPractitionerId,
    };
  });

  return [...fromNotes, ...fromCsv].sort((a, b) =>
    (b.date || b.realizationDate || '').localeCompare(a.date || a.realizationDate || '')
  );
}

export function computePatientFinancialSummary(params: {
  patient: Patient;
  unifiedActs: UnifiedPatientAct[];
  invoices: Invoice[];
  payments: Payment[];
}): PatientFinancialSummary {
  const { patient, unifiedActs, invoices, payments } = params;

  const patientInvoices = invoices.filter((inv) => inv.patientId === patient.id);
  const activeInvoices = patientInvoices.filter((inv) => inv.status !== 'Annulée');
  const cancelledInvoiceIds = new Set(
    patientInvoices.filter((inv) => inv.status === 'Annulée').map((inv) => inv.id)
  );
  const activePayments = payments.filter(
    (p) => p.patientId === patient.id && !cancelledInvoiceIds.has(p.invoiceId)
  );

  let actsTotal = 0;
  let actsReceived = 0;
  let actsRemaining = 0;
  let actsPatientShare = 0;
  let actsInsuranceShare = 0;
  let actsPatientPaid = 0;
  let actsInsurancePaid = 0;
  let actsPatientDue = 0;
  let actsInsuranceDue = 0;
  let unbilledActsRemaining = 0;

  const linkedActInvoiceIds = new Set<string>();
  const seenLinkedInvoiceShareIds = new Set<string>();
  const creditedActIds = new Set<string>();

  for (const act of unifiedActs) {
    creditedActIds.add(act.id);
    const price = Math.max(0, Number(act.price || 0));
    const received = Math.max(0, Number(act.receivedAmount || 0));
    const remaining = Math.max(0, roundCurrency(price - received));

    actsTotal += price;
    actsReceived += received;
    actsRemaining += remaining;

    const inv = act.linkedInvoice;
    if (inv && inv.status !== 'Annulée') {
      linkedActInvoiceIds.add(inv.id);
      if (inv.actId === act.id && !seenLinkedInvoiceShareIds.has(inv.id)) {
        seenLinkedInvoiceShareIds.add(inv.id);
        const rawInsShare = Math.max(0, Number(inv.insuranceShare || 0));
        const invInsShare = Math.min(price, rawInsShare);
        const invPatShare = Math.max(0, roundCurrency(price - invInsShare));
        const invInsPaid = Math.max(0, Number(inv.insurancePaidAmount || 0));
        const invPatPaid = Math.max(0, roundCurrency(received - invInsPaid));

        actsPatientShare += invPatShare;
        actsInsuranceShare += invInsShare;
        actsPatientPaid += invPatPaid;
        actsInsurancePaid += invInsPaid;
        actsPatientDue += Math.max(0, roundCurrency(invPatShare - invPatPaid));
        actsInsuranceDue += Math.max(0, roundCurrency(invInsShare - invInsPaid));
      } else {
        actsPatientShare += price;
        actsPatientPaid += received;
        actsPatientDue += remaining;
      }
    } else {
      unbilledActsRemaining += remaining;
      actsPatientShare += price;
      actsPatientPaid += received;
      actsPatientDue += remaining;
    }
  }

  // Live non-CSV invoices that are NOT attached to a clinical act (e.g., standalone invoices or treatment-plan invoices)
  // Historical CSV invoices (csv_inv_*) are billing/mutuelle printouts reconciled in CSV against clinicalActs and must not double-count acts.
  const standaloneLiveInvoices = activeInvoices.filter(
    (inv) => !inv.id.startsWith('csv_inv_') && !linkedActInvoiceIds.has(inv.id)
  );
  const standaloneLiveInvoiceIds = new Set(standaloneLiveInvoices.map((inv) => inv.id));

  let standaloneTotal = 0;
  let standalonePatientShare = 0;
  let standaloneInsuranceShare = 0;
  let standalonePatientPaid = 0;
  let standaloneInsurancePaid = 0;
  let standalonePatientDue = 0;
  let standaloneInsuranceDue = 0;

  for (const inv of standaloneLiveInvoices) {
    const invTotal = Math.max(0, Number(inv.totalAmount || 0));
    const invInsShare = Math.max(0, Number(inv.insuranceShare || 0));
    const invPatShare = Math.max(
      0,
      inv.patientShare !== undefined ? Number(inv.patientShare) : invTotal - invInsShare
    );
    const invPatPaid = Math.max(0, Number(inv.paidAmount || 0));
    const invInsPaid = Math.max(0, Number(inv.insurancePaidAmount || 0));

    standaloneTotal += invTotal;
    standalonePatientShare += invPatShare;
    standaloneInsuranceShare += invInsShare;
    standalonePatientPaid += invPatPaid;
    standaloneInsurancePaid += invInsPaid;
    standalonePatientDue += Math.max(0, roundCurrency(invPatShare - invPatPaid));
    standaloneInsuranceDue += Math.max(0, roundCurrency(invInsShare - invInsPaid));
  }

  // Post-snapshot live payments not tied to any unified act or standalone live invoice
  // (e.g. a payment registered in Factures directly against a csv_inv_* invoice)
  let unallocatedPatPaid = 0;
  let unallocatedInsPaid = 0;
  for (const pay of activePayments) {
    if (pay.id.startsWith('csv_pay_')) continue;
    if (pay.actIdRef && creditedActIds.has(pay.actIdRef)) continue;
    if (
      pay.invoiceId &&
      (linkedActInvoiceIds.has(pay.invoiceId) || standaloneLiveInvoiceIds.has(pay.invoiceId))
    ) {
      continue;
    }
    const amt = Number(pay.amount || 0);
    if (pay.payerType === 'Mutuelle') {
      unallocatedInsPaid += amt;
    } else {
      unallocatedPatPaid += amt;
    }
  }

  const totalBilled = roundCurrency(actsTotal + standaloneTotal);
  const totalPatientShare = roundCurrency(actsPatientShare + standalonePatientShare);
  const totalInsuranceShare = roundCurrency(actsInsuranceShare + standaloneInsuranceShare);
  const totalPatientPaid = Math.max(
    0,
    roundCurrency(actsPatientPaid + standalonePatientPaid + unallocatedPatPaid)
  );
  const totalInsurancePaid = Math.max(
    0,
    roundCurrency(actsInsurancePaid + standaloneInsurancePaid + unallocatedInsPaid)
  );
  const totalPaidAll = roundCurrency(totalPatientPaid + totalInsurancePaid);
  const patientBalanceDue = Math.max(
    0,
    roundCurrency(actsPatientDue + standalonePatientDue - unallocatedPatPaid)
  );
  const insuranceBalanceDue = Math.max(
    0,
    roundCurrency(actsInsuranceDue + standaloneInsuranceDue - unallocatedInsPaid)
  );
  const totalRemainingDue = roundCurrency(patientBalanceDue + insuranceBalanceDue);

  return {
    totalBilled,
    totalPatientShare,
    totalInsuranceShare,
    totalPatientPaid,
    totalInsurancePaid,
    totalPaidAll,
    patientBalanceDue,
    insuranceBalanceDue,
    totalRemainingDue,
    actsTotal: roundCurrency(actsTotal),
    actsReceived: roundCurrency(actsReceived),
    actsRemaining: roundCurrency(actsRemaining),
    unbilledActsRemaining: roundCurrency(unbilledActsRemaining),
    standaloneInvoicesCount: standaloneLiveInvoices.length,
  };
}
