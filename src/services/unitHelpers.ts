export type InventoryUnit = 'box' | 'tray';

/** Exact weight in kilograms of a single Tray (Boxes have no kg multiplier). */
export const TRAY_WEIGHT_KG = 20 as const;

export function normalizeInventoryUnit(unit?: string | null): InventoryUnit {
  return unit?.toLowerCase() === 'tray' ? 'tray' : 'box';
}

/**
 * Returns total weight in kg for Tray quantities (`quantity * 20`),
 * and `null` for Boxes (Boxes do not convert to kg).
 */
export function getTrayWeightKg(quantity: number, unit?: string | null): number | null {
  if (normalizeInventoryUnit(unit) !== 'tray') return null;
  if (!Number.isFinite(quantity) || quantity <= 0) return 0;
  return quantity * TRAY_WEIGHT_KG;
}

/**
 * Computes line purchase, sale, return, or stock value in rupees:
 * - Box (default): `ROUND(quantity * rate, 2)` (unchanged)
 * - Tray: `ROUND(quantity * 20 * ratePerKg, 2)`
 */
export function calculateUnitLineTotal(
  quantity: number,
  rate: number,
  unit?: string | null
): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(rate) || quantity <= 0 || rate <= 0) {
    return 0;
  }
  const u = normalizeInventoryUnit(unit);
  if (u === 'tray') {
    return Math.round(quantity * TRAY_WEIGHT_KG * rate * 100) / 100;
  }
  return Math.round(quantity * rate * 100) / 100;
}

export function formatUnitLabel(
  quantity: number,
  unit?: string | null,
  options?: { compact?: boolean; capitalize?: boolean }
): string {
  const u = normalizeInventoryUnit(unit);
  const compact = options?.compact ?? false;
  const capitalize = options?.capitalize ?? false;

  if (u === 'tray') {
    if (compact) return capitalize ? 'Tr' : 'tr';
    const word = Math.abs(quantity) === 1 ? 'tray' : 'trays';
    return capitalize ? word.charAt(0).toUpperCase() + word.slice(1) : word;
  }

  if (compact) return capitalize ? 'Bx' : 'bx';
  const word = Math.abs(quantity) === 1 ? 'box' : 'boxes';
  return capitalize ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

export function formatQtyWithKg(
  quantity: number,
  unit?: string | null,
  options?: { compact?: boolean; capitalize?: boolean }
): string {
  const u = normalizeInventoryUnit(unit);
  const label = formatUnitLabel(quantity, u, options);
  if (u === 'tray') {
    const kg = quantity * TRAY_WEIGHT_KG;
    return `${quantity} ${label} (${kg} kg)`;
  }
  return `${quantity} ${label}`;
}

export function formatRateWithUnit(
  rate: number,
  unit?: string | null,
  options?: { compact?: boolean; currencyPrefix?: string }
): string {
  const u = normalizeInventoryUnit(unit);
  const prefix = options?.currencyPrefix ?? '₹';
  const formattedRate = rate.toLocaleString('en-IN');
  if (u === 'tray') {
    return `${prefix}${formattedRate}/kg`;
  }
  return `${prefix}${formattedRate}/${options?.compact ? 'bx' : 'box'}`;
}

export interface SeparatedPackageTotals {
  boxes: number;
  trays: number;
  trayKg: number;
}

export function summarizePackageCounts<T>(
  items: readonly T[],
  getQty: (item: T) => number,
  getUnit: (item: T) => string | null | undefined
): SeparatedPackageTotals {
  let boxes = 0;
  let trays = 0;
  for (const item of items) {
    const qty = Number(getQty(item)) || 0;
    if (qty <= 0) continue;
    if (normalizeInventoryUnit(getUnit(item)) === 'tray') {
      trays += qty;
    } else {
      boxes += qty;
    }
  }
  return {
    boxes,
    trays,
    trayKg: trays * TRAY_WEIGHT_KG,
  };
}

export function formatSeparatedPackageTotals(
  totals: { boxes: number; trays: number },
  options?: {
    capitalize?: boolean;
    compact?: boolean;
    includeZeroBoxes?: boolean;
    separator?: string;
  }
): string {
  const parts: string[] = [];
  if (totals.boxes > 0 || (totals.trays === 0 && options?.includeZeroBoxes !== false)) {
    parts.push(
      formatQtyWithKg(totals.boxes, 'box', {
        compact: options?.compact,
        capitalize: options?.capitalize,
      })
    );
  }
  if (totals.trays > 0) {
    parts.push(
      formatQtyWithKg(totals.trays, 'tray', {
        compact: options?.compact,
        capitalize: options?.capitalize,
      })
    );
  }
  return parts.join(options?.separator ?? ' • ');
}

/**
 * Resolves unit and purchase rate when switching unit on a purchase line.
 * Unallocated lines clear their entered rate (`''` or `0`) when switching Box <-> Tray;
 * keeping the same unit or editing an allocated line preserves the rate.
 */
export function resolveUnitChangePurchaseRate<T extends string | number>(
  currentUnit: InventoryUnit,
  nextUnitInput: string | null | undefined,
  currentRate: T,
  hasAllocations = false
): { unit: InventoryUnit; purchaseRate: T; rateCleared: boolean } {
  const normalizedCurrent = normalizeInventoryUnit(currentUnit);
  const nextUnit = normalizeInventoryUnit(nextUnitInput);

  if (hasAllocations) {
    return {
      unit: normalizedCurrent,
      purchaseRate: currentRate,
      rateCleared: false,
    };
  }

  if (nextUnit !== normalizedCurrent) {
    const clearedRate = (typeof currentRate === 'string' ? '' : 0) as T;
    return {
      unit: nextUnit,
      purchaseRate: clearedRate,
      rateCleared: true,
    };
  }

  return {
    unit: normalizedCurrent,
    purchaseRate: currentRate,
    rateCleared: false,
  };
}
