import { matchesSearchTokens } from './formatters';
import { PatientFinancialSummary } from './patientFinancials';
import { Patient } from '../types/dental';

export type PaymentStatusFilter = 'all' | 'unpaid' | 'paid';
export type PatientAgeGroupFilter = 'all' | 'under18' | '18to60' | 'over60' | 'unknown';

export interface DirectoryPatientFilterOptions {
  searchQuery: string;
  insuranceFilter: string;
  ageGroupFilter: PatientAgeGroupFilter;
  paymentStatusFilter: PaymentStatusFilter;
  canViewFinancialTotals: boolean;
}

export interface DirectoryPaymentStats {
  totalCount: number;
  unpaidCount: number;
  paidCount: number;
  totalPatientBalanceDue: number;
}

export function extractTimestampSignature(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : String(value.getTime());
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.seconds === 'number') {
      return `${rec.seconds}:${typeof rec.nanoseconds === 'number' ? rec.nanoseconds : 0}`;
    }
    if (typeof rec._seconds === 'number') {
      return `${rec._seconds}:${typeof rec._nanoseconds === 'number' ? rec._nanoseconds : 0}`;
    }
    if (typeof rec.toMillis === 'function') {
      try {
        return String((rec.toMillis as () => number)());
      } catch {
        return '';
      }
    }
  }
  return '';
}

export function mergeSyncedPatients(
  csvPatients: Patient[],
  fsPatients: Patient[],
  hiddenPatientIds: Iterable<string> = []
): Patient[] {
  const hiddenSet = new Set(hiddenPatientIds);
  const fsById = new Map(fsPatients.map((item) => [item.id, item]));
  const merged: Patient[] = [];
  const seen = new Set<string>();

  for (const csvItem of csvPatients) {
    if (hiddenSet.has(csvItem.id)) continue;
    const override = fsById.get(csvItem.id);
    seen.add(csvItem.id);
    if (override) {
      if (override.active === false) continue;
      const resolvedFullName =
        `${override.firstName ?? csvItem.firstName ?? ''} ${override.lastName ?? csvItem.lastName ?? ''}`.trim() ||
        csvItem.fullName;
      merged.push({
        ...csvItem,
        ...override,
        fullName: resolvedFullName,
      });
    } else {
      if (csvItem.active === false) continue;
      merged.push(csvItem);
    }
  }

  for (const fsItem of fsPatients) {
    if (seen.has(fsItem.id)) continue;
    if (hiddenSet.has(fsItem.id) || fsItem.active === false) continue;
    const resolvedFullName =
      fsItem.fullName || `${fsItem.firstName || ''} ${fsItem.lastName || ''}`.trim();
    merged.push({
      ...fsItem,
      fullName: resolvedFullName,
    });
  }

  return merged;
}

export function getPatientAgeFromBirthDate(
  birthDate?: string,
  referenceDate: Date = new Date()
): number | null {
  if (!birthDate) return null;
  const trimmed = birthDate.trim();
  if (!trimmed) return null;
  let year = 0;
  let month = 1;
  let day = 1;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  const frMatch = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(trimmed);
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (frMatch) {
    day = Number(frMatch[1]);
    month = Number(frMatch[2]);
    year = Number(frMatch[3]);
  } else {
    const dt = new Date(trimmed);
    if (Number.isNaN(dt.getTime())) return null;
    year = dt.getFullYear();
    month = dt.getMonth() + 1;
    day = dt.getDate();
  }

  if (year < 1900 || year > referenceDate.getFullYear()) return null;
  let age = referenceDate.getFullYear() - year;
  const monthDiff = referenceDate.getMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && referenceDate.getDate() < day)) {
    age -= 1;
  }
  return age >= 0 ? age : null;
}

export function resolvePatientPaymentStatus(
  patient: Patient,
  financialsMap: Map<string, PatientFinancialSummary>
): {
  totalBilled: number;
  totalPaid: number;
  patientBalanceDue: number;
  insuranceBalanceDue: number;
  isUnpaid: boolean;
  isPaid: boolean;
} {
  const fin = financialsMap.get(patient.id);
  const totalBilled = fin ? fin.totalBilled : Math.max(0, Number(patient.totalBilled || 0));
  const totalPaid = fin ? fin.totalPaidAll : 0;
  const patientBalanceDue = fin
    ? fin.patientBalanceDue
    : Math.max(0, Number(patient.remainingDue || 0));
  const insuranceBalanceDue = fin ? fin.insuranceBalanceDue : 0;
  const isUnpaid = patientBalanceDue > 0.01;
  return {
    totalBilled,
    totalPaid,
    patientBalanceDue,
    insuranceBalanceDue,
    isUnpaid,
    isPaid: !isUnpaid,
  };
}

export function filterDirectoryPatients(
  patients: Patient[],
  options: DirectoryPatientFilterOptions,
  financialsMap: Map<string, PatientFinancialSummary>,
  referenceDate: Date = new Date()
): Patient[] {
  const effectivePaymentFilter: PaymentStatusFilter = options.canViewFinancialTotals
    ? options.paymentStatusFilter
    : 'all';

  return patients.filter((p) => {
    if (options.insuranceFilter !== 'all' && p.insuranceType !== options.insuranceFilter) {
      return false;
    }

    if (options.ageGroupFilter !== 'all') {
      const age = getPatientAgeFromBirthDate(p.birthDate, referenceDate);
      if (options.ageGroupFilter === 'under18' && (age === null || age >= 18)) return false;
      if (options.ageGroupFilter === '18to60' && (age === null || age < 18 || age > 60)) {
        return false;
      }
      if (options.ageGroupFilter === 'over60' && (age === null || age <= 60)) return false;
      if (options.ageGroupFilter === 'unknown' && age !== null) return false;
    }

    if (effectivePaymentFilter !== 'all') {
      const { isUnpaid } = resolvePatientPaymentStatus(p, financialsMap);
      if (effectivePaymentFilter === 'unpaid' && !isUnpaid) return false;
      if (effectivePaymentFilter === 'paid' && isUnpaid) return false;
    }

    if (options.searchQuery.trim()) {
      const hay = `${p.fullName || ''} ${p.firstName} ${p.lastName} ${p.fileNumber} ${p.phone} ${p.cin || ''} ${p.insuranceNumber || ''} ${p.referralSource || ''} ${p.gender || ''}`;
      if (!matchesSearchTokens(hay, options.searchQuery)) return false;
    }

    return true;
  });
}

export function computeDirectoryPaymentStats(
  patients: Patient[],
  financialsMap: Map<string, PatientFinancialSummary>
): DirectoryPaymentStats {
  let unpaidCount = 0;
  let paidCount = 0;
  let totalPatientBalanceDue = 0;

  for (const p of patients) {
    const status = resolvePatientPaymentStatus(p, financialsMap);
    if (status.isUnpaid) {
      unpaidCount += 1;
      totalPatientBalanceDue += status.patientBalanceDue;
    } else {
      paidCount += 1;
    }
  }

  return {
    totalCount: patients.length,
    unpaidCount,
    paidCount,
    totalPatientBalanceDue: Math.round(totalPatientBalanceDue * 100) / 100,
  };
}
