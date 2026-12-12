/**
 * Verification script for Non-PO Invoice Ingestion, Partner Auto-Creation,
 * Part/Material/Service Intake & Out-of-Norm Event Documentation
 */

import { Part } from '../src/lib/dal/parts';
import { Partner } from '../src/lib/dal/partners';
import {
  normalizePartnerName,
  findMatchingPartner,
  findMatchingSupplierPart,
  inferItemCategory,
  parseFlexibleDate,
  parseInvoiceTextHeuristic,
  normalizeParsedInvoiceData,
  getSampleInvoiceData,
  buildPartnerDataFromInvoice,
  buildNewPartDataFromInvoiceLine,
  buildRestockPartUpdateFromInvoiceLine,
  buildNonPOReceiptEventPayload,
} from '../src/lib/invoices/invoiceParser';
import { RecordedInvoiceLineSummary } from '../src/types/invoiceIngestion';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${msg}`);
    process.exit(1);
  }
  console.log(`✓ ${msg}`);
}

async function runTests() {
  console.log('\n--- 1. Testing Partner Name Normalization & Fuzzy Matching ---');

  assert(
    normalizePartnerName('Acme Industrial Supply, Inc.') === 'acme industrial supply',
    'Strips legal suffix "Inc." and punctuation'
  );
  assert(
    normalizePartnerName('Summit Fasteners LLC') === 'summit fasteners',
    'Strips legal suffix "LLC"'
  );

  const existingPartners: Partner[] = [
    { id: 'partner-dk', tenantId: 'test-tenant', name: 'DigiKey Corporation', type: 'supplier' },
    { id: 'partner-ms', tenantId: 'test-tenant', name: 'Mouser Electronics, Inc.', type: 'supplier' },
  ];

  const matchedDK = findMatchingPartner(existingPartners, 'DigiKey');
  assert(matchedDK?.id === 'partner-dk', 'Matched "DigiKey" to existing "DigiKey Corporation"');

  const unmatchedNew = findMatchingPartner(existingPartners, 'Summit Industrial Fasteners Co.');
  assert(unmatchedNew === null, 'Unknown vendor returns null (triggers auto-create partner)');

  console.log('\n--- 2. Testing Multi-Supplier Same-SKU Isolation During Invoice Intake ---');

  const existingParts: Part[] = [
    {
      id: 'part-res-dk',
      tenantId: 'test-tenant',
      sku: 'RES-10K-0805',
      supplier: 'DigiKey Corporation',
      description: '10k Resistor',
      quantity: 50,
      parLevel: 20,
      value: 0.12,
      lots: [{ lotNumber: 'LOT-DK-1', quantity: 50, supplier: 'DigiKey Corporation' }],
    },
  ];

  const sameSkuDiffSupplier = findMatchingSupplierPart(
    existingParts,
    'RES-10K-0805',
    'Summit Industrial Fasteners Co.'
  );
  assert(
    sameSkuDiffSupplier === null,
    'Same SKU from a NEW supplier does NOT merge into existing DigiKey part'
  );

  const sameSkuSameSupplier = findMatchingSupplierPart(
    existingParts,
    'RES-10K-0805',
    'DigiKey'
  );
  assert(
    sameSkuSameSupplier?.id === 'part-res-dk',
    'Same SKU from the SAME supplier matches existing part for restocking'
  );

  console.log('\n--- 3. Testing Category Inference & Date Parsing ---');

  assert(inferItemCategory('3/8" Quick-Connect Hydraulic Coupler') === 'part', 'Coupler classified as part');
  assert(inferItemCategory('Blue Threadlocker Adhesive 50mL') === 'material', 'Adhesive classified as material');
  assert(
    inferItemCategory('Emergency Bench Diagnostic & Calibration Service') === 'service',
    'Calibration service classified as service'
  );
  assert(parseFlexibleDate('12/12/2026') === '2026-12-12', 'Parses MM/DD/YYYY to ISO date');
  assert(parseFlexibleDate('2026-12-12') === '2026-12-12', 'Preserves ISO YYYY-MM-DD date');

  console.log('\n--- 4. Testing Heuristic Invoice Text Extraction ---');

  const rawInvoiceText = `
Apex Hydraulics LLC
orders@apexhydraulics.example.com | (555) 890-1234
Invoice #: INV-2026-9914
Date: 12/12/2026
HYD-440 | High-Pressure Seal Kit | 4 | $18.50
MAT-OIL-5G | ISO 46 Hydraulic Oil 5 Gallon | 2 | $42.00
SRV-CRIMP | Same-Day Hose Crimping Service | 1 | $65.00
Total: $223.00
  `;

  const parsedText = parseInvoiceTextHeuristic(rawInvoiceText, existingParts);
  assert(parsedText.supplier.name === 'Apex Hydraulics LLC', `Extracted supplier "${parsedText.supplier.name}"`);
  assert(parsedText.supplier.email === 'orders@apexhydraulics.example.com', 'Extracted supplier email');
  assert(parsedText.invoiceNumber === 'INV-2026-9914', `Extracted invoice number "${parsedText.invoiceNumber}"`);
  assert(parsedText.invoiceDate === '2026-12-12', `Extracted invoice date "${parsedText.invoiceDate}"`);
  assert(parsedText.items.length === 3, `Extracted 3 line items, got ${parsedText.items.length}`);
  assert(parsedText.items[0].itemCategory === 'part' && parsedText.items[0].sku === 'HYD-440', 'Line 1 parsed as part HYD-440');
  assert(parsedText.items[1].itemCategory === 'material', 'Line 2 classified as material');
  assert(parsedText.items[2].itemCategory === 'service', 'Line 3 classified as service');
  assert(parsedText.total === 223, `Extracted invoice total $223.00, got ${parsedText.total}`);

  console.log('\n--- 5. Testing AI Output Normalization & Missing SKU Auto-Gen ---');

  const normalizedMissingSku = normalizeParsedInvoiceData(
    {
      supplier: { name: 'Local Hardware Counter' },
      invoiceNumber: 'RCPT-77',
      items: [
        { description: 'M8 Stainless Hex Bolts (Box of 50)', quantity: 2, lineTotal: 30 },
        { description: 'Rush Delivery Fee', quantity: 1, unitPrice: 15 },
      ],
    },
    existingParts
  );

  assert(Boolean(normalizedMissingSku.items[0].sku), `Auto-generated SKU for part without SKU: ${normalizedMissingSku.items[0].sku}`);
  assert(normalizedMissingSku.items[0].unitPrice === 15, 'Computed unitPrice from lineTotal / quantity (30 / 2 = 15)');
  assert(
    normalizedMissingSku.items[1].itemCategory === 'service' &&
      normalizedMissingSku.items[1].sku.startsWith('SRV-'),
    `Auto-generated SRV- SKU for service line: ${normalizedMissingSku.items[1].sku}`
  );
  assert(normalizedMissingSku.total === 45, `Computed total $45.00, got ${normalizedMissingSku.total}`);

  console.log('\n--- 6. Testing Partner, Part/Material/Service & Non-PO Event Builders ---');

  const sample = getSampleInvoiceData(existingParts);
  const partnerPayload = buildPartnerDataFromInvoice(sample.supplier, sample.invoiceNumber);
  assert(partnerPayload.type === 'supplier', 'Auto-created partner has standard type "supplier"');
  assert(partnerPayload.status === 'active', 'Auto-created partner is active like any other partner');
  assert(partnerPayload.createdWithoutPO === true, 'Partner retains non-PO provenance flag');
  assert(
    !Object.values(partnerPayload).some(v => v === undefined),
    'Partner payload contains zero undefined values (Firestore-safe)'
  );

  // Build new part, material, and service payloads
  const newPartPayload = buildNewPartDataFromInvoiceLine(
    sample.items[0],
    sample.supplier.name,
    'partner-new-1',
    sample.invoiceNumber,
    sample.invoiceDate
  );
  assert(newPartPayload.itemCategory === 'part' && newPartPayload.quantity === 6, 'New part created with qty 6');
  assert(newPartPayload.supplierId === 'partner-new-1', 'New part links to auto-created partner ID');
  assert(Array.isArray(newPartPayload.lots) && newPartPayload.lots.length === 1, 'New part has initial batch/lot record');
  assert(
    !Object.values(newPartPayload).some(v => v === undefined),
    'New part payload contains zero undefined values (Firestore-safe)'
  );

  const newServicePayload = buildNewPartDataFromInvoiceLine(
    sample.items[2],
    sample.supplier.name,
    'partner-new-1',
    sample.invoiceNumber,
    sample.invoiceDate
  );
  assert(
    newServicePayload.itemCategory === 'service' && newServicePayload.quantity === 0,
    'Service catalog entry stored with itemCategory "service" and quantity 0'
  );

  // Build restock update for existing same-supplier part
  const restockUpdate = buildRestockPartUpdateFromInvoiceLine(
    existingParts[0],
    {
      ...sample.items[0],
      sku: 'RES-10K-0805',
      quantity: 25,
      unitPrice: 0.11,
      lotNumber: 'LOT-DK-NEW',
    },
    'DigiKey Corporation',
    'partner-dk',
    'INV-DK-555',
    '2026-12-12'
  );
  assert(restockUpdate.quantity === 75, `Restocked existing part qty 50 + 25 = 75, got ${restockUpdate.quantity}`);
  assert(restockUpdate.lots?.length === 2, 'Restock appended new lot record without overwriting prior lot');

  // Build Non-PO Event record
  const recordedSummaries: RecordedInvoiceLineSummary[] = sample.items.map((it, i) => ({
    partId: `created-part-${i}`,
    sku: it.sku,
    description: it.description,
    itemCategory: it.itemCategory,
    quantity: it.quantity,
    unitPrice: it.unitPrice,
    lineTotal: it.lineTotal,
    lotNumber: it.lotNumber || undefined,
    partWasAutoCreated: true,
  }));

  const receiptEvent = buildNonPOReceiptEventPayload(
    {
      supplier: sample.supplier,
      matchedPartnerId: null,
      invoiceNumber: sample.invoiceNumber,
      invoiceDate: sample.invoiceDate,
      currency: sample.currency,
      invoiceTotal: sample.total,
      exceptionReason: 'unlisted_vendor_purchase',
      orderedBy: 'Alex Morgan',
      receivedBy: 'warehouse@company.com',
      notes: 'Urgent walk-in purchase',
      invoiceFileName: 'invoice-4892.jpg',
      invoiceImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      items: sample.items,
    },
    'partner-new-1',
    true,
    recordedSummaries
  );

  assert(receiptEvent.eventType === 'UNPLANNED_INVOICE_RECEIPT', 'Event type is UNPLANNED_INVOICE_RECEIPT');
  assert(receiptEvent.withoutPO === true && receiptEvent.outOfNorm === true, 'Event flagged withoutPO=true and outOfNorm=true');
  assert(receiptEvent.complianceFlag === 'NO_PO_EXCEPTION', 'Event carries NO_PO_EXCEPTION compliance flag');
  assert(receiptEvent.supplierWasAutoCreated === true, 'Event documents that supplier was auto-created');
  assert(Boolean(receiptEvent.invoiceImageDataUrl), 'Event archives invoice photo data URL for future reference');
  assert(receiptEvent.items?.length === 3, 'Event records all 3 received line item summaries');
  assert(
    !Object.values(receiptEvent).some(v => v === undefined),
    'Non-PO receipt event payload contains zero undefined values (Firestore-safe)'
  );

  console.log('\n🎉 ALL NON-PO INVOICE INGESTION TESTS PASSED SUCCESSFULLY!\n');
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
