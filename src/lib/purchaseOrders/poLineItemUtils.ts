import type { Part } from '@/lib/dal/parts';

export interface POLineItem {
  /** Internal UI-only stable key for React lists; stripped before persisting */
  lineKey?: string;
  partId: string;
  sku: string;
  supplier?: string;
  lotNumber?: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

export type PersistedPOLineItem = Omit<POLineItem, 'lineKey'>;

let lineKeyCounter = 0;

/**
 * Generates a stable client-side key for a PO line item row.
 */
export function createLineKey(): string {
  lineKeyCounter += 1;
  return `po-line-${Date.now()}-${lineKeyCounter}`;
}

/**
 * Creates a blank PO line item row.
 */
export function createEmptyLineItem(): POLineItem {
  return {
    lineKey: createLineKey(),
    partId: '',
    sku: '',
    supplier: '',
    lotNumber: '',
    description: '',
    quantity: 1,
    unitPrice: 0,
  };
}

/**
 * Normalizes a SKU / part number for case-insensitive comparison.
 */
export function normalizeSku(sku?: string | null): string {
  return (sku ?? '').trim().toLowerCase();
}

/**
 * Normalizes a supplier name for case-insensitive comparison.
 */
export function normalizeSupplier(supplier?: string | null): string {
  return (supplier ?? '').trim().toLowerCase();
}

/**
 * Returns a composite identity key for a part or PO line item.
 * Always prefers the unique document ID when present; otherwise combines SKU + Supplier
 * so parts with the same part number from different suppliers never collide.
 */
export function getPartIdentityKey(item: {
  partId?: string;
  id?: string;
  sku?: string;
  supplier?: string;
}): string {
  const id = (item.partId || item.id || '').trim();
  if (id) return `id:${id}`;
  return `sku:${normalizeSku(item.sku)}::supplier:${normalizeSupplier(item.supplier)}`;
}

/**
 * Determines whether two part/line references point to the exact same supplier-specific part.
 * Parts sharing the same SKU from different suppliers return false.
 */
export function isSameSupplierPart(
  a: { partId?: string; id?: string; sku?: string; supplier?: string },
  b: { partId?: string; id?: string; sku?: string; supplier?: string }
): boolean {
  const idA = (a.partId || a.id || '').trim();
  const idB = (b.partId || b.id || '').trim();
  if (idA && idB) {
    return idA === idB;
  }

  const skuA = normalizeSku(a.sku);
  const skuB = normalizeSku(b.sku);
  if (!skuA || !skuB || skuA !== skuB) {
    return false;
  }

  return normalizeSupplier(a.supplier) === normalizeSupplier(b.supplier);
}

/**
 * Multi-term search filter for parts across SKU, supplier, description, lot numbers, and bin.
 * Every whitespace-separated token must match at least one searchable field.
 */
export function filterPartsBySearch(parts: Part[], searchText: string): Part[] {
  const trimmed = searchText.trim().toLowerCase();
  if (!trimmed) return parts;

  const tokens = trimmed.split(/\s+/).filter(Boolean);

  return parts.filter(part => {
    const sku = (part.sku ?? '').toLowerCase();
    const supplier = (part.supplier ?? '').toLowerCase();
    const description = (part.description ?? '').toLowerCase();
    const lotNumber = (part.lotNumber ?? '').toLowerCase();
    const binName = (part.binName ?? '').toLowerCase();
    const lotNumbers = Array.isArray(part.lots)
      ? part.lots.map(l => (l.lotNumber ?? '').toLowerCase())
      : [];

    return tokens.every(
      token =>
        sku.includes(token) ||
        supplier.includes(token) ||
        description.includes(token) ||
        lotNumber.includes(token) ||
        binName.includes(token) ||
        lotNumbers.some(ln => ln.includes(token))
    );
  });
}

/**
 * Formats a clear display label for a selected part, including supplier to distinguish
 * parts that share the same part number (SKU) across different suppliers.
 */
export function formatPartDisplayLabel(
  part: Pick<Part, 'sku' | 'description' | 'supplier'>
): string {
  const sku = part.sku || 'No SKU';
  const desc = part.description || 'No description';
  const supplier = (part.supplier ?? '').trim();
  return supplier ? `${sku} — ${desc} (${supplier})` : `${sku} — ${desc}`;
}

/**
 * Applies a part selection (or deselection when `part.id` is empty) to a PO line item.
 * When switching to a different part ID (including same SKU from a different supplier),
 * resets part-specific fields (supplier, lotNumber, description, unitPrice) to the newly
 * selected part's values so the previous supplier's details do not bleed over.
 */
export function applyPartSelectionToLineItem(
  currentItem: POLineItem,
  part: Part
): POLineItem {
  if (!part || !part.id) {
    return {
      ...currentItem,
      partId: '',
      sku: '',
      supplier: '',
      lotNumber: '',
      description: '',
      unitPrice: 0,
    };
  }

  const isSamePart = currentItem.partId === part.id;

  return {
    ...currentItem,
    partId: part.id,
    sku: part.sku || '',
    supplier: part.supplier || '',
    lotNumber: isSamePart
      ? currentItem.lotNumber || part.lotNumber || ''
      : part.lotNumber || '',
    description: part.description || '',
    unitPrice: isSamePart
      ? currentItem.unitPrice || part.value || 0
      : part.value ?? 0,
  };
}

/**
 * Finds existing parts matching the given SKU, partitioned by whether they share
 * the same supplier or come from a different supplier.
 */
export function findDuplicatePartMatches(
  existingParts: Part[],
  sku: string,
  supplier: string
): {
  sameSkuAndSupplier: Part[];
  sameSkuDifferentSupplier: Part[];
} {
  const targetSku = normalizeSku(sku);
  if (!targetSku) {
    return { sameSkuAndSupplier: [], sameSkuDifferentSupplier: [] };
  }

  const targetSupplier = normalizeSupplier(supplier);
  const sameSkuAndSupplier: Part[] = [];
  const sameSkuDifferentSupplier: Part[] = [];

  for (const part of existingParts) {
    if (normalizeSku(part.sku) !== targetSku) continue;
    if (normalizeSupplier(part.supplier) === targetSupplier) {
      sameSkuAndSupplier.push(part);
    } else {
      sameSkuDifferentSupplier.push(part);
    }
  }

  return { sameSkuAndSupplier, sameSkuDifferentSupplier };
}

/**
 * Recursively strips `undefined` properties from plain objects and arrays before writing
 * to Firestore, while preserving null, primitives, Dates, and Firestore FieldValue sentinels.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .filter(item => item !== undefined)
      .map(item => stripUndefinedDeep(item)) as unknown as T;
  }

  const proto = Object.getPrototypeOf(value);
  // Preserve non-plain objects (Date, Firestore FieldValue/Timestamp, etc.)
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      result[k] = stripUndefinedDeep(v);
    }
  }
  return result as T;
}

/**
 * Prepares PO line items for persistence:
 * - Filters to rows with a selected `partId`
 * - Preserves distinct supplier-specific parts even when they share the same SKU
 * - Strips internal UI-only `lineKey` and any `undefined` properties
 */
export function sanitizePOLineItemsForSave(
  lineItems: POLineItem[]
): PersistedPOLineItem[] {
  return lineItems
    .filter(item => Boolean(item.partId && item.partId.trim()))
    .map(({ lineKey: _lineKey, ...rest }) => {
      const cleaned: PersistedPOLineItem = {
        partId: rest.partId.trim(),
        sku: (rest.sku ?? '').trim(),
        description: (rest.description ?? '').trim(),
        quantity: Math.max(1, Number(rest.quantity) || 1),
        unitPrice: Math.max(0, Number(rest.unitPrice) || 0),
      };

      const supplier = (rest.supplier ?? '').trim();
      if (supplier) {
        cleaned.supplier = supplier;
      }

      const lotNumber = (rest.lotNumber ?? '').trim();
      if (lotNumber) {
        cleaned.lotNumber = lotNumber;
      }

      return cleaned;
    });
}
