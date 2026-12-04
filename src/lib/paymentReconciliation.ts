import { Invoice, InvoiceStatus, Payment, PaymentMethod, TreatmentPlan } from '../types/dental';

export interface PaymentEditInput {
  amount: number;
  method: PaymentMethod;
  payerType: 'Patient' | 'Mutuelle';
  isAdvance: boolean;
  date: string;
  chequeNumber: string;
  bankName: string;
  chequeDepositDate: string;
  notes: string;
}

export interface LinkedActSummary {
  id: string;
  price: number;
  receivedAmount: number;
  status?: string;
  source?: 'note' | 'csv';
}

export interface PaymentReconciliationResult {
  paymentPatch: {
    amount: number;
    method: PaymentMethod;
    payerType: 'Patient' | 'Mutuelle';
    isAdvance: boolean;
    date: string;
    chequeNumber: string;
    bankName: string;
    chequeDepositDate: string;
    notes: string;
    remainingBalance?: number;
  };
  invoicePatch: {
    paidAmount: number;
    insurancePaidAmount: number;
    status: InvoiceStatus;
    insuranceClaimStatus: NonNullable<Invoice['insuranceClaimStatus']>;
  } | null;
  nextActReceived: number | null;
  nextActRemaining: number | null;
  nextActStatus: 'En attente' | 'En cours' | 'Fini' | null;
  nextPlanStatus: TreatmentPlan['status'] | null;
}

const VALID_PAYMENT_METHODS: PaymentMethod[] = [
  'Espèces',
  'Carte bancaire',
  'Virement',
  'Chèque',
  'Solde Portefeuille',
];

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

export function validatePaymentEditAmount(
  amount: number,
  originalAmount: number
): string | null {
  if (!Number.isFinite(amount) || amount === 0) {
    return 'Veuillez saisir un montant différent de 0 MAD.';
  }
  if (originalAmount >= 0 && amount < 0) {
    return 'Le montant encaissé doit être strictement positif.';
  }
  return null;
}

export function computePaymentReconciliation(params: {
  oldPayment: Payment;
  input: PaymentEditInput;
  linkedInvoice?: Invoice | null;
  linkedAct?: LinkedActSummary | null;
  linkedPlanStatus?: TreatmentPlan['status'] | null;
  fallbackDate?: string;
}): PaymentReconciliationResult {
  const {
    oldPayment,
    input,
    linkedInvoice = null,
    linkedAct = null,
    linkedPlanStatus = null,
    fallbackDate = '',
  } = params;

  const oldAmt = Number(oldPayment.amount || 0);
  const newAmt = roundCurrency(Number(input.amount));
  const deltaTotal = roundCurrency(newAmt - oldAmt);

  const safeMethod: PaymentMethod = VALID_PAYMENT_METHODS.includes(input.method)
    ? input.method
    : oldPayment.method || 'Espèces';
  const safePayerType: 'Patient' | 'Mutuelle' =
    input.payerType === 'Mutuelle' ? 'Mutuelle' : 'Patient';
  const safeDate = (input.date || oldPayment.date || fallbackDate).trim().slice(0, 20);
  const safeChequeNumber =
    safeMethod === 'Chèque' ? input.chequeNumber.trim().slice(0, 60) : '';
  const safeBankName =
    safeMethod === 'Chèque' ? input.bankName.trim().slice(0, 80) : '';
  const safeChequeDepositDate =
    safeMethod === 'Chèque' ? input.chequeDepositDate.trim().slice(0, 20) : '';
  const safeNotes = input.notes.trim().slice(0, 250);

  let invoicePatch: PaymentReconciliationResult['invoicePatch'] = null;
  let nextPlanStatus: TreatmentPlan['status'] | null = null;
  let totalInvPaidAfter = 0;

  if (linkedInvoice) {
    const oldPatientAmt = oldPayment.payerType === 'Mutuelle' ? 0 : oldAmt;
    const oldInsAmt = oldPayment.payerType === 'Mutuelle' ? oldAmt : 0;
    const newPatientAmt = safePayerType === 'Mutuelle' ? 0 : newAmt;
    const newInsAmt = safePayerType === 'Mutuelle' ? newAmt : 0;

    const deltaPatient = newPatientAmt - oldPatientAmt;
    const deltaInsurance = newInsAmt - oldInsAmt;

    const nextInvPaid = Math.max(
      0,
      roundCurrency(Number(linkedInvoice.paidAmount || 0) + deltaPatient)
    );
    const nextInvInsPaid = Math.max(
      0,
      roundCurrency(Number(linkedInvoice.insurancePaidAmount || 0) + deltaInsurance)
    );
    totalInvPaidAfter = roundCurrency(nextInvPaid + nextInvInsPaid);
    const invTotal = Math.max(0, Number(linkedInvoice.totalAmount || 0));

    let nextInvStatus: InvoiceStatus = linkedInvoice.status;
    if (linkedInvoice.status !== 'Annulée') {
      if (invTotal > 0 && totalInvPaidAfter >= invTotal - 0.01) {
        nextInvStatus = 'Payée';
      } else if (totalInvPaidAfter > 0.01) {
        nextInvStatus = 'Partiellement payée';
      } else {
        nextInvStatus = 'Émise';
      }
    }

    let nextClaimStatus: NonNullable<Invoice['insuranceClaimStatus']> =
      linkedInvoice.insuranceClaimStatus || 'Aucune';
    const insShare = Math.max(0, Number(linkedInvoice.insuranceShare || 0));
    if (safePayerType === 'Mutuelle') {
      if ((insShare > 0 && nextInvInsPaid >= insShare - 0.01) || (insShare === 0 && nextInvInsPaid > 0)) {
        nextClaimStatus = 'Remboursée';
      } else {
        nextClaimStatus = 'En attente remboursement';
      }
    } else if (oldPayment.payerType === 'Mutuelle') {
      if (nextInvInsPaid <= 0.01) {
        nextClaimStatus =
          linkedInvoice.insuranceType && linkedInvoice.insuranceType !== 'Aucune'
            ? 'Dossier déposé'
            : 'Aucune';
      } else if (insShare > 0 && nextInvInsPaid < insShare - 0.01) {
        nextClaimStatus = 'En attente remboursement';
      }
    }

    invoicePatch = {
      paidAmount: nextInvPaid,
      insurancePaidAmount: nextInvInsPaid,
      status: nextInvStatus,
      insuranceClaimStatus: nextClaimStatus,
    };

    if (linkedInvoice.planId && linkedPlanStatus) {
      if (nextInvStatus === 'Payée' && linkedPlanStatus === 'En cours') {
        nextPlanStatus = 'Terminé';
      } else if (nextInvStatus !== 'Payée' && linkedPlanStatus === 'Terminé') {
        nextPlanStatus = 'En cours';
      }
    }
  }

  let nextActReceived: number | null = null;
  let nextActRemaining: number | null = null;
  let nextActStatus: 'En attente' | 'En cours' | 'Fini' | null = null;
  let paymentRemainingBalance: number | undefined = oldPayment.remainingBalance;

  if (linkedAct) {
    const actPrice = Math.max(0, Number(linkedAct.price || 0));
    const currentReceived = Math.max(0, Number(linkedAct.receivedAmount || 0));
    nextActReceived = Math.max(0, roundCurrency(currentReceived + deltaTotal));
    nextActRemaining = Math.max(0, roundCurrency(actPrice - nextActReceived));
    paymentRemainingBalance = nextActRemaining;

    if (actPrice > 0 && nextActRemaining <= 0.01) {
      nextActStatus = 'Fini';
    } else if (linkedAct.status === 'Fini' && nextActRemaining > 0.01) {
      nextActStatus = 'En cours';
    } else if (linkedAct.status === 'En cours' || nextActReceived > 0.01) {
      nextActStatus = 'En cours';
    } else {
      nextActStatus = 'En attente';
    }
  } else if (typeof oldPayment.remainingBalance === 'number') {
    paymentRemainingBalance = Math.max(
      0,
      roundCurrency(Number(oldPayment.remainingBalance) - deltaTotal)
    );
  } else if (linkedInvoice) {
    paymentRemainingBalance = Math.max(
      0,
      roundCurrency(Number(linkedInvoice.totalAmount || 0) - totalInvPaidAfter)
    );
  }

  return {
    paymentPatch: {
      amount: newAmt,
      method: safeMethod,
      payerType: safePayerType,
      isAdvance: Boolean(input.isAdvance),
      date: safeDate,
      chequeNumber: safeChequeNumber,
      bankName: safeBankName,
      chequeDepositDate: safeChequeDepositDate,
      notes: safeNotes,
      ...(typeof paymentRemainingBalance === 'number'
        ? { remainingBalance: paymentRemainingBalance }
        : {}),
    },
    invoicePatch,
    nextActReceived,
    nextActRemaining,
    nextActStatus,
    nextPlanStatus,
  };
}
