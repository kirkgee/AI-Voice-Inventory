export type InvoiceItemCategory = 'part' | 'material' | 'service';

export type NonPOExceptionReason =
  | 'emergency_field_purchase'
  | 'unlisted_vendor_purchase'
  | 'staff_counter_or_card_purchase'
  | 'urgent_repair_parts'
  | 'service_or_consumable_ad_hoc'
  | 'other';

export const NON_PO_EXCEPTION_LABELS: Record<NonPOExceptionReason, string> = {
  emergency_field_purchase: 'Emergency / Urgent Field Purchase (No PO)',
  unlisted_vendor_purchase: 'Ordered from Unlisted / New Supplier Without PO',
  staff_counter_or_card_purchase: 'Staff Walk-In / Credit Card Purchase Without PO',
  urgent_repair_parts: 'Urgent Repair Parts Bypassing Standard PO Flow',
  service_or_consumable_ad_hoc: 'Ad-Hoc Service or Consumable Supply Receipt',
  other: 'Other Out-of-Norm Receipt Without PO',
};

export interface ExtractedSupplierInfo {
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  website?: string;
  taxId?: string;
}

export interface ExtractedInvoiceLineItem {
  tempId: string;
  sku: string;
  description: string;
  itemCategory: InvoiceItemCategory;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  unitOfMeasure?: string;
  lotNumber?: string;
  expirationDate?: string;
  locationId?: string;
  binName?: string;
  parLevel?: number;
  /** Matched existing Part ID (same SKU + same supplier) if user chooses to restock existing */
  matchedPartId?: string | null;
  /** 'create_new' creates a new catalog part; 'restock_existing' adds qty/lot to matchedPartId */
  action: 'create_new' | 'restock_existing';
}

export interface ParsedInvoiceData {
  supplier: ExtractedSupplierInfo;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string;
  currency: string;
  subtotal?: number;
  tax?: number;
  total: number;
  items: ExtractedInvoiceLineItem[];
  notes?: string;
  confidence?: 'high' | 'medium' | 'low';
}

export interface InvoiceParseApiResponse {
  success: boolean;
  provider: 'gemini' | 'openai' | 'heuristic' | 'manual';
  data?: ParsedInvoiceData;
  warning?: string;
  error?: string;
}

export interface RecordedInvoiceLineSummary {
  partId: string;
  sku: string;
  description: string;
  itemCategory: InvoiceItemCategory;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  lotNumber?: string;
  locationId?: string;
  binName?: string;
  partWasAutoCreated: boolean;
}

export interface InventoryReceiptEvent {
  id: string;
  tenantId: string;
  eventType: 'UNPLANNED_INVOICE_RECEIPT' | 'INVOICE_ITEM_RECEIVED' | 'REPAIR_USAGE' | string;
  /** Explicitly flags that this receipt occurred outside the normal PO process */
  withoutPO: boolean;
  outOfNorm: boolean;
  complianceFlag?: 'NO_PO_EXCEPTION' | string;
  exceptionReason?: NonPOExceptionReason | string;
  exceptionReasonLabel?: string;
  reviewStatus?: 'pending_review' | 'acknowledged' | 'reconciled';
  invoiceNumber?: string;
  invoiceDate?: string;
  invoiceTotal?: number;
  currency?: string;
  supplierId?: string;
  supplierName?: string;
  supplierWasAutoCreated?: boolean;
  orderedBy?: string;
  receivedBy?: string;
  invoiceFileName?: string;
  /** Compact compressed JPEG data URL so staff can visually inspect the invoice later */
  invoiceImageDataUrl?: string;
  items?: RecordedInvoiceLineSummary[];
  /** Fields present on per-item inventory events */
  partId?: string;
  sku?: string;
  quantityDelta?: number;
  referenceType?: string;
  referenceId?: string;
  referenceNumber?: string;
  notes?: string;
  timestamp?: any;
  createdAt?: any;
  [key: string]: any;
}

export interface InvoiceIngestionInput {
  supplier: ExtractedSupplierInfo;
  /** If set, links to an existing Partner instead of creating a new one */
  matchedPartnerId?: string | null;
  invoiceNumber: string;
  invoiceDate: string;
  currency: string;
  invoiceTotal: number;
  exceptionReason: NonPOExceptionReason;
  orderedBy: string;
  receivedBy: string;
  notes?: string;
  invoiceFileName?: string;
  invoiceImageDataUrl?: string;
  items: ExtractedInvoiceLineItem[];
}

export interface InvoiceIngestionResult {
  receiptEventId: string;
  supplierId: string;
  supplierName: string;
  supplierWasAutoCreated: boolean;
  createdPartsCount: number;
  restockedPartsCount: number;
  recordedItems: RecordedInvoiceLineSummary[];
}
