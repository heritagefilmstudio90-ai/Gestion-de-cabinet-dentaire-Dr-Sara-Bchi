export interface ActHierarchyItem {
  id: string;
  parentActId?: string;
  date: string;
  realizationDate?: string;
  actName: string;
  tooth?: string;
  price: number;
  receivedAmount: number;
  remainingAmount: number;
}

export interface SubActGroupSummary {
  subActsCount: number;
  totalPrice: number;
  totalReceived: number;
  totalRemaining: number;
}

export interface FlattenedActRow<T extends ActHierarchyItem> {
  act: T;
  isSubAct: boolean;
  isOrphanSubAct: boolean;
  parentAct?: T;
  subActsCount: number;
  visibleSubActsCount: number;
  groupTotals: SubActGroupSummary;
}

/**
 * Vérifie si un acte peut être rattaché en sous-acte d'un acte cible sans cycle ni hiérarchie > 2 niveaux.
 */
export function canAssignParentAct<T extends ActHierarchyItem>(
  candidateParentId: string,
  childActId: string | null,
  allActs: readonly T[]
): boolean {
  const cleanParentId = candidateParentId.trim();
  if (!cleanParentId) return true;
  if (childActId && cleanParentId === childActId) return false;

  const byId = new Map(allActs.map((a) => [a.id, a]));
  const parentAct = byId.get(cleanParentId);
  if (!parentAct) return false;

  // Un acte qui possède déjà ses propres sous-actes ne peut pas devenir sous-acte d'un autre acte
  if (childActId && allActs.some((a) => (a.parentActId || '') === childActId)) {
    return false;
  }

  // Empêcher un sous-acte de devenir parent (hiérarchie claire Acte principal -> Sous-actes)
  if ((parentAct.parentActId || '').trim() !== '') {
    return false;
  }

  // Vérification anti-cycle de sécurité
  const visited = new Set<string>(childActId ? [childActId] : []);
  let cursor: T | undefined = parentAct;
  while (cursor) {
    if (visited.has(cursor.id)) return false;
    visited.add(cursor.id);
    const nextParentId = (cursor.parentActId || '').trim();
    cursor = nextParentId ? byId.get(nextParentId) : undefined;
  }

  return true;
}

/**
 * Liste les actes principaux éligibles pour rattacher un nouvel acte ou un acte existant en tant que sous-acte.
 */
export function getEligibleParentActs<T extends ActHierarchyItem>(
  editingActId: string | null,
  allActs: readonly T[]
): T[] {
  if (editingActId && allActs.some((a) => (a.parentActId || '') === editingActId)) {
    return [];
  }
  return allActs.filter(
    (act) => act.id !== editingActId && (act.parentActId || '').trim() === ''
  );
}

/**
 * Construit l'affichage hiérarchique Acte principal -> Sous-actes tout en préservant les résultats filtrés/recherchés.
 */
export function buildHierarchicalActRows<T extends ActHierarchyItem>(
  visibleActs: readonly T[],
  allActs: readonly T[]
): FlattenedActRow<T>[] {
  const allById = new Map(allActs.map((a) => [a.id, a]));
  const visibleById = new Map(visibleActs.map((a) => [a.id, a]));

  const allChildrenByParent = new Map<string, T[]>();
  for (const act of allActs) {
    const pid = (act.parentActId || '').trim();
    if (!pid || pid === act.id) continue;
    const list = allChildrenByParent.get(pid) || [];
    list.push(act);
    allChildrenByParent.set(pid, list);
  }

  const visibleChildrenByParent = new Map<string, T[]>();
  for (const act of visibleActs) {
    const pid = (act.parentActId || '').trim();
    if (!pid || pid === act.id) continue;
    if (!visibleById.has(pid)) continue;
    const list = visibleChildrenByParent.get(pid) || [];
    list.push(act);
    visibleChildrenByParent.set(pid, list);
  }

  const computeGroupTotals = (root: T): SubActGroupSummary => {
    const children = allChildrenByParent.get(root.id) || [];
    return children.reduce<SubActGroupSummary>(
      (acc, child) => ({
        subActsCount: acc.subActsCount + 1,
        totalPrice: acc.totalPrice + Math.max(0, Number(child.price || 0)),
        totalReceived: acc.totalReceived + Math.max(0, Number(child.receivedAmount || 0)),
        totalRemaining: acc.totalRemaining + Math.max(0, Number(child.remainingAmount || 0)),
      }),
      {
        subActsCount: 0,
        totalPrice: Math.max(0, Number(root.price || 0)),
        totalReceived: Math.max(0, Number(root.receivedAmount || 0)),
        totalRemaining: Math.max(0, Number(root.remainingAmount || 0)),
      }
    );
  };

  const rows: FlattenedActRow<T>[] = [];
  const emittedIds = new Set<string>();

  for (const act of visibleActs) {
    if (emittedIds.has(act.id)) continue;
    const pid = (act.parentActId || '').trim();

    // Si c'est un sous-acte dont le parent est également visible, il sera affiché sous son parent
    if (pid && pid !== act.id && visibleById.has(pid)) {
      continue;
    }

    const parentAct = pid && pid !== act.id ? allById.get(pid) : undefined;
    const isSubAct = Boolean(pid && pid !== act.id);
    const isOrphanSubAct = isSubAct;
    const allSubs = allChildrenByParent.get(act.id) || [];
    const visSubs = (visibleChildrenByParent.get(act.id) || []).slice().sort((a, b) =>
      (a.date || a.realizationDate || '').localeCompare(b.date || b.realizationDate || '')
    );

    rows.push({
      act,
      isSubAct,
      isOrphanSubAct,
      parentAct,
      subActsCount: allSubs.length,
      visibleSubActsCount: visSubs.length,
      groupTotals: computeGroupTotals(act),
    });
    emittedIds.add(act.id);

    for (const sub of visSubs) {
      if (emittedIds.has(sub.id)) continue;
      rows.push({
        act: sub,
        isSubAct: true,
        isOrphanSubAct: false,
        parentAct: act,
        subActsCount: 0,
        visibleSubActsCount: 0,
        groupTotals: {
          subActsCount: 0,
          totalPrice: Math.max(0, Number(sub.price || 0)),
          totalReceived: Math.max(0, Number(sub.receivedAmount || 0)),
          totalRemaining: Math.max(0, Number(sub.remainingAmount || 0)),
        },
      });
      emittedIds.add(sub.id);
    }
  }

  return rows;
}
