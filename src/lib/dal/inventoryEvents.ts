import { db } from '@/lib/firebaseClient';
import {
  collection,
  getDocs,
  addDoc,
  onSnapshot,
  query,
  where,
  serverTimestamp,
  Timestamp,
  Unsubscribe,
  DocumentData,
  QuerySnapshot,
} from 'firebase/firestore';
import * as partnersDal from './partners';
import * as partsDal from './parts';
import { stripUndefinedDeep } from '@/lib/purchaseOrders/poLineItemUtils';
import {
  buildNewPartDataFromInvoiceLine,
  buildNonPOReceiptEventPayload,
  buildPartnerDataFromInvoice,
  buildRestockPartUpdateFromInvoiceLine,
  findMatchingPartner,
  findMatchingSupplierPart,
} from '@/lib/invoices/invoiceParser';
import {
  InventoryReceiptEvent,
  InvoiceIngestionInput,
  InvoiceIngestionResult,
  RecordedInvoiceLineSummary,
} from '@/types/invoiceIngestion';

const EVENTS_COLLECTION = 'inventory_events';
const AUDIT_COLLECTION = 'auditLogs';

function normalizeTimestamp(val: any): string | undefined {
  if (!val) return undefined;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return undefined;
}

function mapDocToEvent(docId: string, data: DocumentData): InventoryReceiptEvent {
  return {
    id: docId,
    ...data,
    timestamp: normalizeTimestamp(data.timestamp) || normalizeTimestamp(data.createdAt),
    createdAt: normalizeTimestamp(data.createdAt) || normalizeTimestamp(data.timestamp),
  } as InventoryReceiptEvent;
}

/**
 * Gets all inventory events for a tenant, sorted newest first.
 */
export async function getAll(tenantId: string): Promise<InventoryReceiptEvent[]> {
  const q = query(collection(db, EVENTS_COLLECTION), where('tenantId', '==', tenantId));
  const snapshot = await getDocs(q);
  return snapshot.docs
    .map(d => mapDocToEvent(d.id, d.data()))
    .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
}

/**
 * Subscribes to all inventory events for a tenant in real time (sorted newest first).
 */
export function subscribeAll(
  tenantId: string,
  callback: (
    events: InventoryReceiptEvent[],
    metadata: { fromCache: boolean; hasPendingWrites: boolean }
  ) => void
): Unsubscribe {
  const q = query(collection(db, EVENTS_COLLECTION), where('tenantId', '==', tenantId));
  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snapshot: QuerySnapshot<DocumentData>) => {
      const events = snapshot.docs
        .map(d => mapDocToEvent(d.id, d.data()))
        .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
      callback(events, {
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites,
      });
    }
  );
}

/**
 * Gets only out-of-norm / non-PO invoice receipt events for a tenant.
 */
export async function getNonPOInvoiceReceipts(
  tenantId: string
): Promise<InventoryReceiptEvent[]> {
  const all = await getAll(tenantId);
  return all.filter(
    ev => ev.eventType === 'UNPLANNED_INVOICE_RECEIPT' || (ev.withoutPO && ev.outOfNorm)
  );
}

/**
 * Ingests a non-PO invoice:
 * 1. Resolves or auto-creates the Supplier in the standard `partners` collection.
 * 2. Creates new Parts/Materials/Services or restocks existing same-supplier items in `parts`.
 * 3. Documents the out-of-norm (No-PO) receipt event immutably in `inventory_events`
 *    along with per-item receipt events and an `auditLogs` record.
 */
export async function ingestNonPOInvoice(
  tenantId: string,
  input: InvoiceIngestionInput,
  existingPartners?: partnersDal.Partner[],
  existingParts?: partsDal.Part[]
): Promise<InvoiceIngestionResult> {
  const cleanSupplierName = input.supplier.name.trim();
  if (!cleanSupplierName) {
    throw new Error('Supplier / Partner name is required to ingest an invoice.');
  }
  if (!input.items || input.items.length === 0) {
    throw new Error('At least one line item (part, material, or service) is required.');
  }

  // Load current partners & parts if caller didn't supply them
  const partnersList = existingPartners ?? (await partnersDal.getAll(tenantId));
  const partsList = existingParts ?? (await partsDal.getAll(tenantId));

  // 1. Resolve or auto-create Supplier Partner
  let supplierId = (input.matchedPartnerId || '').trim();
  let supplierName = cleanSupplierName;
  let supplierWasAutoCreated = false;

  if (supplierId) {
    const matched = partnersList.find(p => p.id === supplierId);
    if (matched?.name) {
      supplierName = matched.name;
    }
  } else {
    const existingMatch = findMatchingPartner(partnersList, cleanSupplierName);
    if (existingMatch) {
      supplierId = existingMatch.id;
      supplierName = existingMatch.name || cleanSupplierName;
    } else {
      const partnerPayload = buildPartnerDataFromInvoice(
        input.supplier,
        input.invoiceNumber
      );
      supplierId = await partnersDal.create(tenantId, partnerPayload);
      supplierWasAutoCreated = true;
    }
  }

  // 2. Create or restock each Part / Material / Service
  const recordedItems: RecordedInvoiceLineSummary[] = [];
  let createdPartsCount = 0;
  let restockedPartsCount = 0;

  for (const item of input.items) {
    if (!item.sku?.trim() && !item.description?.trim()) continue;

    let resolvedPartId = '';
    let partWasAutoCreated = false;

    const existingPartMatch =
      item.action === 'restock_existing'
        ? (item.matchedPartId
            ? partsList.find(p => p.id === item.matchedPartId) || null
            : findMatchingSupplierPart(partsList, item.sku, supplierName))
        : null;

    if (existingPartMatch) {
      const updatePayload = buildRestockPartUpdateFromInvoiceLine(
        existingPartMatch,
        item,
        supplierName,
        supplierId,
        input.invoiceNumber,
        input.invoiceDate
      );
      await partsDal.update(tenantId, existingPartMatch.id, updatePayload);
      resolvedPartId = existingPartMatch.id;
      restockedPartsCount += 1;
    } else {
      const newPartPayload = buildNewPartDataFromInvoiceLine(
        item,
        supplierName,
        supplierId,
        input.invoiceNumber,
        input.invoiceDate
      );
      resolvedPartId = await partsDal.create(tenantId, newPartPayload);
      partWasAutoCreated = true;
      createdPartsCount += 1;
    }

    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = Math.max(0, Number(item.unitPrice) || 0);
    const lineTotal = Math.round(qty * unitPrice * 100) / 100;

    recordedItems.push(
      stripUndefinedDeep({
        partId: resolvedPartId,
        sku: item.sku.trim(),
        description: item.description.trim(),
        itemCategory: item.itemCategory,
        quantity: qty,
        unitPrice,
        lineTotal,
        lotNumber: item.lotNumber?.trim() || undefined,
        locationId: item.locationId?.trim() || undefined,
        binName: item.binName?.trim() || undefined,
        partWasAutoCreated,
      })
    );
  }

  if (recordedItems.length === 0) {
    throw new Error('No valid line items found to ingest.');
  }

  // 3. Log primary immutable Non-PO Invoice Receipt event in `inventory_events`
  const receiptEventPayload = buildNonPOReceiptEventPayload(
    {
      ...input,
      supplier: { ...input.supplier, name: supplierName },
    },
    supplierId,
    supplierWasAutoCreated,
    recordedItems
  );

  const eventDocRef = await addDoc(collection(db, EVENTS_COLLECTION), {
    ...receiptEventPayload,
    tenantId,
    timestamp: serverTimestamp(),
    createdAt: serverTimestamp(),
  });
  const receiptEventId = eventDocRef.id;

  // 4. Log per-item receipt events linked back to the primary invoice receipt event
  for (const item of recordedItems) {
    try {
      await addDoc(
        collection(db, EVENTS_COLLECTION),
        stripUndefinedDeep({
          tenantId,
          eventType: 'INVOICE_ITEM_RECEIVED',
          withoutPO: true,
          outOfNorm: true,
          complianceFlag: 'NO_PO_EXCEPTION',
          partId: item.partId,
          sku: item.sku,
          itemCategory: item.itemCategory,
          quantityDelta: item.itemCategory === 'service' ? 0 : item.quantity,
          unitPrice: item.unitPrice,
          supplierId,
          supplierName,
          lotNumber: item.lotNumber,
          referenceType: 'non_po_invoice_receipt',
          referenceId: receiptEventId,
          referenceNumber: receiptEventPayload.invoiceNumber,
          orderedBy: receiptEventPayload.orderedBy,
          receivedBy: receiptEventPayload.receivedBy,
          notes: `Received ${item.quantity}x ${item.sku} from ${supplierName} without PO (Invoice #${receiptEventPayload.invoiceNumber})`,
          timestamp: serverTimestamp(),
        })
      );
    } catch (err) {
      console.error(`Failed to log per-item event for ${item.partId}:`, err);
    }
  }

  // 5. Log immutable audit trail entry in `auditLogs`
  try {
    await addDoc(
      collection(db, AUDIT_COLLECTION),
      stripUndefinedDeep({
        tenantId,
        action: 'INGEST_INVOICE_WITHOUT_PO',
        entityType: 'inventory_event',
        entityId: receiptEventId,
        userEmail: input.receivedBy?.trim() || 'operator',
        details: {
          withoutPO: true,
          outOfNorm: true,
          invoiceNumber: receiptEventPayload.invoiceNumber,
          supplierId,
          supplierName,
          supplierWasAutoCreated,
          createdPartsCount,
          restockedPartsCount,
          invoiceTotal: receiptEventPayload.invoiceTotal,
          exceptionReason: input.exceptionReason,
        },
        createdAt: serverTimestamp(),
      })
    );
  } catch (err) {
    console.error('Failed to write non-PO invoice audit log:', err);
  }

  return {
    receiptEventId,
    supplierId,
    supplierName,
    supplierWasAutoCreated,
    createdPartsCount,
    restockedPartsCount,
    recordedItems,
  };
}
