import type { Part, LotRecord } from '@/lib/dal/parts';
import type { Partner } from '@/lib/dal/partners';
import {
  ExtractedInvoiceLineItem,
  ExtractedSupplierInfo,
  InventoryReceiptEvent,
  InvoiceIngestionInput,
  InvoiceItemCategory,
  NON_PO_EXCEPTION_LABELS,
  ParsedInvoiceData,
  RecordedInvoiceLineSummary,
} from '@/types/invoiceIngestion';
import {
  generateLotNumber,
  generatePartNumber,
} from '@/lib/stocking/barcodeUtils';
import {
  normalizeSku,
  normalizeSupplier,
  stripUndefinedDeep,
} from '@/lib/purchaseOrders/poLineItemUtils';

let tempLineCounter = 0;
function nextTempId(): string {
  tempLineCounter += 1;
  return `inv-line-${Date.now()}-${tempLineCounter}`;
}

/**
 * Normalizes a company/supplier name for fuzzy matching by stripping common
 * legal suffixes (Inc, LLC, Corp, Ltd, Co) and punctuation.
 */
export function normalizePartnerName(name?: string | null): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/[.,'"&/\\-]/g, ' ')
    .replace(/\b(inc|incorporated|llc|l l c|ltd|limited|corp|corporation|co|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Finds an existing Partner matching the given supplier name (case- and suffix-insensitive).
 */
export function findMatchingPartner(
  partners: Partner[],
  supplierName?: string | null
): Partner | null {
  const cleanTarget = normalizePartnerName(supplierName);
  if (!cleanTarget) return null;

  // Prefer exact normalized match first
  const exact = partners.find(p => normalizePartnerName(p.name) === cleanTarget);
  if (exact) return exact;

  return null;
}

/**
 * Finds an existing Part matching BOTH the SKU and Supplier so that parts with the
 * same part number from a DIFFERENT supplier are never erroneously merged together.
 */
export function findMatchingSupplierPart(
  parts: Part[],
  sku?: string | null,
  supplierName?: string | null
): Part | null {
  const targetSku = normalizeSku(sku);
  if (!targetSku) return null;

  const targetSupplier = normalizePartnerName(supplierName) || normalizeSupplier(supplierName);

  const match = parts.find(p => {
    if (normalizeSku(p.sku) !== targetSku) return false;
    const partSupplierNorm = normalizePartnerName(p.supplier) || normalizeSupplier(p.supplier);
    // Require supplier match when either specifies a supplier (prevents cross-supplier collision)
    if (targetSupplier && partSupplierNorm) {
      return partSupplierNorm === targetSupplier;
    }
    return !targetSupplier && !partSupplierNorm;
  });

  return match || null;
}

/**
 * Infers whether an invoice line item represents a part, material, or service.
 */
export function inferItemCategory(
  description: string,
  explicitCategory?: string
): InvoiceItemCategory {
  const lowerExplicit = (explicitCategory || '').trim().toLowerCase();
  if (lowerExplicit === 'part' || lowerExplicit === 'material' || lowerExplicit === 'service') {
    return lowerExplicit;
  }

  const lower = (description || '').toLowerCase();
  if (
    /\b(labor|labour|service|freight|shipping|delivery|installation|calibration|inspection|diagnostic|fee|consulting|maintenance|repair service|disposal)\b/.test(
      lower
    )
  ) {
    return 'service';
  }
  if (
    /\b(wire|cable|adhesive|glue|solder|flux|tape|sealant|lubricant|oil|grease|paint|primer|sheet|lumber|concrete|shingle|pipe|tubing|coolant|chemical|solvent|spool|roll|ft|feet|gallon|liter|kg|lb)\b/.test(
      lower
    )
  ) {
    return 'material';
  }
  return 'part';
}

/**
 * Normalizes raw parsed invoice JSON (from Gemini/OpenAI or heuristic parser)
 * into strongly-typed, UI-ready `ParsedInvoiceData`, auto-generating missing SKUs
 * and matching existing supplier-specific catalog items.
 */
export function normalizeParsedInvoiceData(
  raw: any,
  existingParts: Part[] = []
): ParsedInvoiceData {
  const today = new Date().toISOString().slice(0, 10);

  const rawSupplier = raw?.supplier || {};
  const supplierName = String(
    rawSupplier.name || raw?.supplierName || raw?.vendor || ''
  ).trim();

  const supplier: ExtractedSupplierInfo = {
    name: supplierName,
    email: rawSupplier.email ? String(rawSupplier.email).trim() : undefined,
    phone: rawSupplier.phone ? String(rawSupplier.phone).trim() : undefined,
    address: rawSupplier.address ? String(rawSupplier.address).trim() : undefined,
    website: rawSupplier.website ? String(rawSupplier.website).trim() : undefined,
    taxId: rawSupplier.taxId ? String(rawSupplier.taxId).trim() : undefined,
  };

  const rawItems: any[] = Array.isArray(raw?.items) ? raw.items : [];
  const runningParts = [...existingParts];

  const items: ExtractedInvoiceLineItem[] = rawItems
    .filter(item => item && (item.description || item.sku || item.name))
    .map(item => {
      const description = String(item.description || item.name || item.sku || '').trim();
      const category = inferItemCategory(description, item.itemCategory || item.category);
      const rawSku = String(item.sku || item.partNumber || item.itemCode || '').trim();

      const prefix =
        category === 'service' ? 'SRV' : category === 'material' ? 'MAT' : 'PRT';
      const sku = rawSku || generatePartNumber(prefix, runningParts);

      // Reserve generated SKU so subsequent missing-SKU rows get distinct sequential numbers
      if (!rawSku) {
        runningParts.push({ id: `temp-${sku}`, tenantId: '', sku });
      }

      const quantity = Math.max(1, Number(item.quantity ?? item.qty ?? 1) || 1);
      const parsedUnitPrice = Number(item.unitPrice ?? item.price ?? item.rate);
      const parsedLineTotal = Number(item.lineTotal ?? item.total ?? item.amount);

      let unitPrice = 0;
      let lineTotal = 0;

      if (!Number.isNaN(parsedUnitPrice) && parsedUnitPrice >= 0) {
        unitPrice = Math.round(parsedUnitPrice * 100) / 100;
        lineTotal =
          !Number.isNaN(parsedLineTotal) && parsedLineTotal >= 0
            ? Math.round(parsedLineTotal * 100) / 100
            : Math.round(quantity * unitPrice * 100) / 100;
      } else if (!Number.isNaN(parsedLineTotal) && parsedLineTotal >= 0) {
        lineTotal = Math.round(parsedLineTotal * 100) / 100;
        unitPrice = Math.round((lineTotal / quantity) * 100) / 100;
      }

      const matchedPart = findMatchingSupplierPart(existingParts, sku, supplier.name);

      return {
        tempId: nextTempId(),
        sku,
        description: description || sku,
        itemCategory: category,
        quantity,
        unitPrice,
        lineTotal,
        unitOfMeasure: item.unitOfMeasure ? String(item.unitOfMeasure).trim() : undefined,
        lotNumber:
          category === 'service'
            ? ''
            : item.lotNumber
              ? String(item.lotNumber).trim()
              : generateLotNumber(sku),
        expirationDate: item.expirationDate ? String(item.expirationDate).trim() : '',
        locationId: matchedPart?.locationId || '',
        binName: matchedPart?.binName || '',
        parLevel: matchedPart?.parLevel ?? (category === 'service' ? 0 : 5),
        matchedPartId: matchedPart?.id ?? null,
        action: matchedPart ? 'restock_existing' : 'create_new',
      };
    });

  const computedItemsTotal =
    Math.round(items.reduce((sum, it) => sum + it.quantity * it.unitPrice, 0) * 100) / 100;

  const rawTotal = Number(raw?.total);
  const total =
    !Number.isNaN(rawTotal) && rawTotal > 0 ? Math.round(rawTotal * 100) / 100 : computedItemsTotal;

  const invoiceDateRaw = String(raw?.invoiceDate || raw?.date || '').trim();
  const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(invoiceDateRaw)
    ? invoiceDateRaw
    : parseFlexibleDate(invoiceDateRaw) || today;

  return {
    supplier,
    invoiceNumber: String(raw?.invoiceNumber || raw?.invoiceNo || '').trim(),
    invoiceDate,
    dueDate: raw?.dueDate ? parseFlexibleDate(String(raw.dueDate)) || undefined : undefined,
    currency: String(raw?.currency || 'USD').trim().toUpperCase(),
    subtotal: raw?.subtotal !== undefined && !Number.isNaN(Number(raw.subtotal))
      ? Number(raw.subtotal)
      : computedItemsTotal,
    tax: raw?.tax !== undefined && !Number.isNaN(Number(raw.tax)) ? Number(raw.tax) : undefined,
    total,
    items,
    notes: raw?.notes ? String(raw.notes).trim() : undefined,
    confidence:
      raw?.confidence === 'high' || raw?.confidence === 'medium' || raw?.confidence === 'low'
        ? raw.confidence
        : items.length > 0 && supplier.name
          ? 'medium'
          : 'low',
  };
}

/**
 * Attempts to convert common invoice date strings (MM/DD/YYYY, Month DD, YYYY, YYYY-MM-DD)
 * into ISO YYYY-MM-DD format.
 */
export function parseFlexibleDate(input?: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const slashMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (slashMatch) {
    const m = slashMatch[1].padStart(2, '0');
    const d = slashMatch[2].padStart(2, '0');
    const y = slashMatch[3].length === 2 ? `20${slashMatch[3]}` : slashMatch[3];
    return `${y}-${m}-${d}`;
  }

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Pure heuristic invoice text parser (used as an offline/no-API-key fallback when
 * staff paste invoice text or OCR output).
 */
export function parseInvoiceTextHeuristic(
  rawText: string,
  existingParts: Part[] = []
): ParsedInvoiceData {
  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  let supplierName = '';
  let email: string | undefined;
  let phone: string | undefined;
  let invoiceNumber = '';
  let invoiceDate = '';
  let total = 0;

  for (const line of lines) {
    if (!email) {
      const m = line.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      if (m) email = m[0];
    }
    if (!phone) {
      const m = line.match(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/);
      if (m) phone = m[0];
    }
    if (!invoiceNumber) {
      const m = line.match(/(?:invoice|inv|receipt)\s*(?:#|no\.?|number)?\s*[:#-]?\s*([A-Z0-9-]{3,})/i);
      if (m) invoiceNumber = m[1].trim();
    }
    if (!invoiceDate) {
      const m = line.match(
        /(?:date|issued|invoice date)\s*[:]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i
      );
      if (m) invoiceDate = parseFlexibleDate(m[1]) || '';
    }
    const totalMatch = line.match(/^(?:grand\s+)?(?:invoice\s+)?total(?:\s+due)?\s*[:]?\s*\$?\s*([\d,]+\.\d{2})/i);
    if (totalMatch) {
      total = Number(totalMatch[1].replace(/,/g, '')) || total;
    }
    if (!supplierName) {
      const vendorLabel = line.match(/^(?:vendor|supplier|from|sold by)\s*[:]\s*(.+)$/i);
      if (vendorLabel) {
        supplierName = vendorLabel[1].trim();
      }
    }
  }

  // Fallback supplier name: first meaningful header line that isn't "INVOICE" or a date/number
  if (!supplierName) {
    const candidate = lines.find(
      l =>
        !/^(invoice|receipt|packing slip|bill to|ship to|date|qty|sku|item|description|total|subtotal|tax)/i.test(
          l
        ) &&
        !/^\d/.test(l) &&
        !l.includes('@') &&
        l.length >= 3
    );
    if (candidate) supplierName = candidate;
  }

  const parsedItems: any[] = [];
  for (const line of lines) {
    // Skip summary/header lines
    if (
      /^(invoice|receipt|date|due date|subtotal|sub-total|tax|sales tax|grand total|total|balance|bill to|ship to|vendor|supplier|phone|email|qty\s+desc|sku\s+)/i.test(
        line
      )
    ) {
      continue;
    }

    // Pattern A: "SKU | Description | Qty | $UnitPrice" or tab/pipe delimited
    if (line.includes('|') || line.includes('\t')) {
      const cols = line
        .split(/[|\t]/)
        .map(c => c.trim())
        .filter(Boolean);
      if (cols.length >= 3) {
        const prices = cols
          .map((c, idx) => ({ idx, val: c.match(/^\$?\s*([\d,]+\.\d{2})$/) }))
          .filter(x => x.val);
        const qtys = cols
          .map((c, idx) => ({ idx, val: c.match(/^(?:qty[:\s]*)?(\d+)$/i) }))
          .filter(x => x.val);

        if (prices.length > 0) {
          const unitPrice = Number(prices[0].val![1].replace(/,/g, ''));
          const qty = qtys.length > 0 ? Number(qtys[0].val![1]) : 1;
          const textCols = cols.filter(
            (_, idx) =>
              !prices.some(p => p.idx === idx) && !qtys.some(q => q.idx === idx)
          );
          const sku = textCols.length >= 2 ? textCols[0] : '';
          const description = textCols.length >= 2 ? textCols.slice(1).join(' ') : textCols[0] || '';
          if (description || sku) {
            parsedItems.push({ sku, description, quantity: qty, unitPrice });
            continue;
          }
        }
      }
    }

    // Pattern B: "<qty>x <description> @ $<price>" or "<SKU> <description> <qty> $<unitPrice> $<lineTotal>"
    const qtyAtMatch = line.match(
      /^(\d+)\s*[xX]\s+(.+?)\s+@\s*\$?\s*([\d,]+\.\d{2})(?:\s*=?\s*\$?\s*([\d,]+\.\d{2}))?$/
    );
    if (qtyAtMatch) {
      parsedItems.push({
        quantity: Number(qtyAtMatch[1]),
        description: qtyAtMatch[2].trim(),
        unitPrice: Number(qtyAtMatch[3].replace(/,/g, '')),
        lineTotal: qtyAtMatch[4] ? Number(qtyAtMatch[4].replace(/,/g, '')) : undefined,
      });
      continue;
    }

    // Pattern C: "<SKU?> <Description> <Qty> $<UnitPrice> [$<Total>]"
    const trailingPricesMatch = line.match(
      /^(.+?)\s+(\d+)\s+\$?\s*([\d,]+\.\d{2})(?:\s+\$?\s*([\d,]+\.\d{2}))?$/
    );
    if (trailingPricesMatch) {
      const lead = trailingPricesMatch[1].trim();
      const firstTokenMatch = lead.match(/^([A-Z0-9][A-Z0-9\-_]{2,19})\s+(.+)$/);
      parsedItems.push({
        sku: firstTokenMatch ? firstTokenMatch[1] : '',
        description: firstTokenMatch ? firstTokenMatch[2].trim() : lead,
        quantity: Number(trailingPricesMatch[2]),
        unitPrice: Number(trailingPricesMatch[3].replace(/,/g, '')),
        lineTotal: trailingPricesMatch[4]
          ? Number(trailingPricesMatch[4].replace(/,/g, ''))
          : undefined,
      });
    }
  }

  return normalizeParsedInvoiceData(
    {
      supplier: { name: supplierName, email, phone },
      invoiceNumber,
      invoiceDate,
      total,
      items: parsedItems,
      confidence: parsedItems.length > 0 && supplierName ? 'medium' : 'low',
    },
    existingParts
  );
}

/**
 * Provides a realistic sample invoice payload for staff training / quick testing.
 */
export function getSampleInvoiceData(existingParts: Part[] = []): ParsedInvoiceData {
  return normalizeParsedInvoiceData(
    {
      supplier: {
        name: 'Summit Industrial Fasteners & Supply Co.',
        email: 'orders@summitindustrial.example.com',
        phone: '(555) 234-8910',
        address: '412 Commerce Pkwy, Suite B, Columbus, OH 43215',
      },
      invoiceNumber: `INV-${new Date().getFullYear()}-4892`,
      invoiceDate: new Date().toISOString().slice(0, 10),
      currency: 'USD',
      subtotal: 294.5,
      tax: 22.09,
      total: 316.59,
      confidence: 'high',
      notes: 'Counter pickup by field technician — emergency job site restock',
      items: [
        {
          sku: 'HYD-CPL-38',
          description: '3/8" Quick-Connect Hydraulic Coupler (Steel)',
          itemCategory: 'part',
          quantity: 6,
          unitPrice: 24.5,
          lineTotal: 147.0,
        },
        {
          sku: 'MAT-LOCTITE-243',
          description: 'Blue Threadlocker Medium Strength 50mL Bottle',
          itemCategory: 'material',
          quantity: 3,
          unitPrice: 27.5,
          lineTotal: 82.5,
        },
        {
          sku: 'SRV-HOSE-CRIMP',
          description: 'Custom Hydraulic Hose Crimping & Pressure Test Service',
          itemCategory: 'service',
          quantity: 1,
          unitPrice: 65.0,
          lineTotal: 65.0,
        },
      ],
    },
    existingParts
  );
}

/**
 * Builds a clean, Firestore-safe Partner document payload for a newly discovered supplier.
 * Stored in the standard `partners` collection so it behaves identically to any other supplier.
 */
export function buildPartnerDataFromInvoice(
  supplier: ExtractedSupplierInfo,
  invoiceNumber: string
): Omit<Partner, 'id' | 'tenantId'> {
  return stripUndefinedDeep({
    name: supplier.name.trim(),
    type: 'supplier',
    status: 'active',
    email: supplier.email?.trim() || undefined,
    phone: supplier.phone?.trim() || undefined,
    address: supplier.address?.trim() || undefined,
    website: supplier.website?.trim() || undefined,
    taxId: supplier.taxId?.trim() || undefined,
    onboardingSource: 'invoice_intake_no_po',
    createdWithoutPO: true,
    notes: invoiceNumber
      ? `Auto-created from non-PO invoice #${invoiceNumber}`
      : 'Auto-created from non-PO invoice intake',
  });
}

/**
 * Builds a clean, Firestore-safe Part document payload from an invoice line item.
 * Stored in the standard `parts` collection so parts, materials, and services are treated
 * identically to every other inventory item.
 */
export function buildNewPartDataFromInvoiceLine(
  item: ExtractedInvoiceLineItem,
  supplierName: string,
  supplierId: string,
  invoiceNumber: string,
  invoiceDate: string
): Omit<Part, 'id' | 'tenantId'> {
  const cleanSku = item.sku.trim();
  const cleanLot = (item.lotNumber || '').trim();
  const cleanLocId = (item.locationId || '').trim() || undefined;
  const cleanBin = (item.binName || '').trim() || undefined;
  const qty = Math.max(0, Number(item.quantity) || 0);

  const initialLots: LotRecord[] =
    item.itemCategory !== 'service' && cleanLot
      ? [
          stripUndefinedDeep({
            lotNumber: cleanLot,
            quantity: qty,
            locationId: cleanLocId,
            binName: cleanBin,
            receivedDate: invoiceDate || new Date().toISOString().slice(0, 10),
            expirationDate: item.expirationDate?.trim() || undefined,
            supplier: supplierName.trim(),
            notes: `Received without PO via invoice #${invoiceNumber || 'N/A'}`,
          }),
        ]
      : [];

  return stripUndefinedDeep({
    sku: cleanSku,
    description: item.description.trim(),
    supplier: supplierName.trim(),
    supplierId,
    itemCategory: item.itemCategory,
    type:
      item.itemCategory === 'service'
        ? 'SERVICE'
        : item.itemCategory === 'material'
          ? 'MATERIAL'
          : 'PART',
    quantity: item.itemCategory === 'service' ? 0 : qty,
    parLevel: Math.max(0, Number(item.parLevel ?? (item.itemCategory === 'service' ? 0 : 5))),
    value: Math.max(0, Number(item.unitPrice) || 0),
    lotNumber: item.itemCategory !== 'service' ? cleanLot || undefined : undefined,
    expirationDate: item.expirationDate?.trim() || undefined,
    lots: initialLots,
    locationId: cleanLocId,
    binName: cleanBin,
    createdWithoutPO: true,
    sourceInvoiceNumber: invoiceNumber || undefined,
  });
}

/**
 * Builds an update payload to restock an existing same-supplier Part with a newly received lot.
 */
export function buildRestockPartUpdateFromInvoiceLine(
  existingPart: Part,
  item: ExtractedInvoiceLineItem,
  supplierName: string,
  supplierId: string,
  invoiceNumber: string,
  invoiceDate: string
): Partial<Part> {
  const addedQty = Math.max(0, Number(item.quantity) || 0);
  const newQty =
    item.itemCategory === 'service'
      ? Number(existingPart.quantity ?? 0)
      : Number(existingPart.quantity ?? 0) + addedQty;

  const cleanLot =
    item.itemCategory !== 'service'
      ? (item.lotNumber || '').trim() || generateLotNumber(existingPart.sku || item.sku)
      : '';
  const targetLocId = (item.locationId || '').trim() || existingPart.locationId || undefined;
  const targetBin = (item.binName || '').trim() || existingPart.binName || undefined;

  const updatedLots: LotRecord[] = Array.isArray(existingPart.lots)
    ? [...existingPart.lots]
    : [];

  if (cleanLot && item.itemCategory !== 'service') {
    const existingIdx = updatedLots.findIndex(
      l => l.lotNumber.toLowerCase() === cleanLot.toLowerCase()
    );
    if (existingIdx >= 0) {
      updatedLots[existingIdx] = stripUndefinedDeep({
        ...updatedLots[existingIdx],
        quantity: (updatedLots[existingIdx].quantity || 0) + addedQty,
        locationId: targetLocId,
        binName: targetBin,
        expirationDate: item.expirationDate?.trim() || updatedLots[existingIdx].expirationDate,
      });
    } else {
      updatedLots.unshift(
        stripUndefinedDeep({
          lotNumber: cleanLot,
          quantity: addedQty,
          locationId: targetLocId,
          binName: targetBin,
          receivedDate: invoiceDate || new Date().toISOString().slice(0, 10),
          expirationDate: item.expirationDate?.trim() || undefined,
          supplier: supplierName.trim(),
          notes: `Restocked without PO via invoice #${invoiceNumber || 'N/A'}`,
        })
      );
    }
  }

  return stripUndefinedDeep({
    quantity: newQty,
    value: item.unitPrice > 0 ? item.unitPrice : existingPart.value,
    supplier: supplierName.trim() || existingPart.supplier,
    supplierId: supplierId || existingPart.supplierId,
    lotNumber: cleanLot || existingPart.lotNumber,
    lots: updatedLots,
    locationId: targetLocId,
    binName: targetBin,
  });
}

/**
 * Builds the immutable `inventory_events` document recording a non-PO (out-of-norm) invoice receipt.
 */
export function buildNonPOReceiptEventPayload(
  input: InvoiceIngestionInput,
  supplierId: string,
  supplierWasAutoCreated: boolean,
  recordedItems: RecordedInvoiceLineSummary[]
): Omit<InventoryReceiptEvent, 'id' | 'tenantId' | 'timestamp' | 'createdAt'> {
  const computedTotal =
    Math.round(recordedItems.reduce((sum, it) => sum + it.lineTotal, 0) * 100) / 100;

  return stripUndefinedDeep({
    eventType: 'UNPLANNED_INVOICE_RECEIPT',
    withoutPO: true,
    outOfNorm: true,
    complianceFlag: 'NO_PO_EXCEPTION',
    exceptionReason: input.exceptionReason,
    exceptionReasonLabel:
      NON_PO_EXCEPTION_LABELS[input.exceptionReason] || 'Received Without PO (Outside Norm)',
    reviewStatus: 'pending_review',
    invoiceNumber: input.invoiceNumber.trim() || `NO-PO-${Date.now()}`,
    invoiceDate: input.invoiceDate || new Date().toISOString().slice(0, 10),
    invoiceTotal: input.invoiceTotal > 0 ? input.invoiceTotal : computedTotal,
    currency: (input.currency || 'USD').trim().toUpperCase(),
    supplierId,
    supplierName: input.supplier.name.trim(),
    supplierWasAutoCreated,
    orderedBy: input.orderedBy.trim() || 'Unspecified staff',
    receivedBy: input.receivedBy.trim() || 'Unspecified staff',
    invoiceFileName: input.invoiceFileName?.trim() || undefined,
    invoiceImageDataUrl: input.invoiceImageDataUrl || undefined,
    items: recordedItems,
    referenceType: 'non_po_invoice',
    referenceNumber: input.invoiceNumber.trim() || undefined,
    notes:
      input.notes?.trim() ||
      `Received ${recordedItems.length} item(s) from ${input.supplier.name.trim()} without a Purchase Order (outside standard procurement workflow).`,
  });
}
