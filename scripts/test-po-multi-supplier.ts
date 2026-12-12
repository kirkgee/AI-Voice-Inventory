/**
 * Verification script for multi-supplier Purchase Order line items and same-SKU parts
 */

import { Part } from '../src/lib/dal/parts';
import { PurchaseOrder } from '../src/lib/dal/purchaseOrders';
import {
  POLineItem,
  createEmptyLineItem,
  applyPartSelectionToLineItem,
  sanitizePOLineItemsForSave,
  filterPartsBySearch,
  formatPartDisplayLabel,
  findDuplicatePartMatches,
  getPartIdentityKey,
  isSameSupplierPart,
  stripUndefinedDeep,
} from '../src/lib/purchaseOrders/poLineItemUtils';
import { calculatePartMetrics } from '../src/lib/stocking/inventoryMetrics';
import { resolveScanCode } from '../src/lib/stocking/barcodeUtils';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${msg}`);
    process.exit(1);
  }
  console.log(`✓ ${msg}`);
}

async function runTests() {
  console.log('\n--- 1. Testing Same-SKU Parts from Different Suppliers in PO Line Items ---');

  const partDigiKey: Part = {
    id: 'part-res-digikey',
    tenantId: 'test-tenant',
    sku: 'RES-10K-0805',
    supplier: 'DigiKey',
    lotNumber: 'LOT-DK-001',
    description: '10k Ohm 0805 SMD Resistor',
    quantity: 20,
    parLevel: 50,
    value: 0.12,
  };

  const partMouser: Part = {
    id: 'part-res-mouser',
    tenantId: 'test-tenant',
    sku: 'RES-10K-0805',
    supplier: 'Mouser',
    lotNumber: 'LOT-MS-002',
    description: '10k Ohm 0805 SMD Resistor',
    quantity: 10,
    parLevel: 50,
    value: 0.10,
  };

  const partArrow: Part = {
    id: 'part-res-arrow',
    tenantId: 'test-tenant',
    sku: 'RES-10K-0805',
    supplier: 'Arrow',
    description: '10k Ohm 0805 SMD Resistor',
    quantity: 0,
    parLevel: 25,
    value: 0.09,
  };

  const catalog: Part[] = [partDigiKey, partMouser, partArrow];

  assert(
    getPartIdentityKey(partDigiKey) !== getPartIdentityKey(partMouser),
    'Parts with same SKU from different suppliers have distinct identity keys'
  );
  assert(
    !isSameSupplierPart(partDigiKey, partMouser),
    'isSameSupplierPart returns false for same SKU from different suppliers'
  );
  assert(
    !isSameSupplierPart(
      { sku: 'RES-10K-0805', supplier: 'DigiKey' },
      { sku: 'RES-10K-0805', supplier: 'Mouser' }
    ),
    'isSameSupplierPart returns false even without IDs when suppliers differ'
  );
  assert(
    isSameSupplierPart(
      { sku: 'RES-10K-0805', supplier: 'DigiKey' },
      { sku: 'res-10k-0805', supplier: ' digikey ' }
    ),
    'isSameSupplierPart matches same SKU and same supplier case-insensitively'
  );

  // Add both same-SKU parts from different suppliers as separate lines on the same PO
  let line1: POLineItem = createEmptyLineItem();
  line1 = applyPartSelectionToLineItem(line1, partDigiKey);
  line1.quantity = 100;

  let line2: POLineItem = createEmptyLineItem();
  line2 = applyPartSelectionToLineItem(line2, partMouser);
  line2.quantity = 250;

  assert(line1.partId === 'part-res-digikey' && line1.supplier === 'DigiKey', 'Line 1 selected DigiKey part');
  assert(line2.partId === 'part-res-mouser' && line2.supplier === 'Mouser', 'Line 2 selected Mouser part');
  assert(line1.unitPrice === 0.12 && line2.unitPrice === 0.10, 'Each line item retains its supplier unit price');

  // Switching line 2 from Mouser to Arrow (same SKU, different supplier) must replace supplier/price/lot cleanly
  const switchedLine2 = applyPartSelectionToLineItem(line2, partArrow);
  assert(switchedLine2.partId === 'part-res-arrow', 'Switching line updates partId to Arrow part');
  assert(switchedLine2.supplier === 'Arrow', 'Switching line updates supplier to Arrow');
  assert(switchedLine2.unitPrice === 0.09, 'Switching line replaces previous supplier unitPrice (0.10 -> 0.09)');
  assert(switchedLine2.lotNumber === '', 'Switching line clears previous supplier lotNumber when new part has none');

  // Deselecting clears part-specific fields cleanly
  const clearedLine = applyPartSelectionToLineItem(line1, { id: '', tenantId: '' } as Part);
  assert(
    clearedLine.partId === '' &&
      clearedLine.sku === '' &&
      clearedLine.supplier === '' &&
      clearedLine.lotNumber === '' &&
      clearedLine.unitPrice === 0,
    'Deselection resets partId, sku, supplier, lotNumber, and unitPrice'
  );

  // Persisting both same-SKU parts on the same PO preserves both lines without undefined or lineKey
  const blankLine = createEmptyLineItem();
  const savedItems = sanitizePOLineItemsForSave([line1, line2, blankLine]);
  assert(savedItems.length === 2, `Expected 2 valid persisted PO lines, got ${savedItems.length}`);
  assert(
    savedItems[0].partId === 'part-res-digikey' && savedItems[0].supplier === 'DigiKey',
    'Persisted line 1 retains DigiKey partId and supplier'
  );
  assert(
    savedItems[1].partId === 'part-res-mouser' && savedItems[1].supplier === 'Mouser',
    'Persisted line 2 retains Mouser partId and supplier'
  );
  assert(
    !('lineKey' in savedItems[0]) && !('lineKey' in savedItems[1]),
    'Internal UI lineKey stripped before Firestore persistence'
  );

  console.log('\n--- 2. Testing Part Search & Display Disambiguation ---');

  const skuSearch = filterPartsBySearch(catalog, 'RES-10K-0805');
  assert(skuSearch.length === 3, `SKU search returns all 3 supplier variants, got ${skuSearch.length}`);

  const supplierSearch = filterPartsBySearch(catalog, 'Mouser');
  assert(
    supplierSearch.length === 1 && supplierSearch[0].id === 'part-res-mouser',
    'Supplier search filters to Mouser part'
  );

  const combinedSearch = filterPartsBySearch(catalog, 'RES-10K Arrow');
  assert(
    combinedSearch.length === 1 && combinedSearch[0].id === 'part-res-arrow',
    'Multi-term search "RES-10K Arrow" finds exact supplier variant'
  );

  const labelDK = formatPartDisplayLabel(partDigiKey);
  const labelMS = formatPartDisplayLabel(partMouser);
  assert(labelDK !== labelMS, 'Display labels disambiguate identical SKUs by supplier');
  assert(labelDK.includes('DigiKey') && labelMS.includes('Mouser'), 'Display labels include supplier names');

  console.log('\n--- 3. Testing Duplicate Part Match Detection ---');

  const diffSupplierCheck = findDuplicatePartMatches(catalog, 'RES-10K-0805', 'Newark');
  assert(
    diffSupplierCheck.sameSkuAndSupplier.length === 0 &&
      diffSupplierCheck.sameSkuDifferentSupplier.length === 3,
    'Same SKU with new supplier "Newark" is recognized as distinct supplier variant'
  );

  const sameSupplierCheck = findDuplicatePartMatches(catalog, 'RES-10K-0805', 'digikey');
  assert(
    sameSupplierCheck.sameSkuAndSupplier.length === 1 &&
      sameSupplierCheck.sameSkuDifferentSupplier.length === 2,
    'Same SKU with existing supplier "digikey" partitions same vs other suppliers accurately'
  );

  console.log('\n--- 4. Testing Deep Undefined Stripping for Firestore Safety ---');

  const now = new Date('2026-10-20T00:00:00Z');
  const rawPartPayload = {
    sku: 'RES-10K-0805',
    supplier: 'Newark',
    description: '10k Resistor',
    expirationDate: undefined,
    locationId: undefined,
    binName: undefined,
    type: undefined,
    quantity: 0,
    value: 0.08,
    notes: null,
    createdAt: now,
    lots: [
      {
        lotNumber: 'LOT-NW-1',
        quantity: 0,
        locationId: undefined,
        binName: undefined,
        supplier: 'Newark',
      },
    ],
  };

  const cleanedPayload = stripUndefinedDeep(rawPartPayload);
  assert(!Object.prototype.hasOwnProperty.call(cleanedPayload, 'locationId'), 'Top-level undefined field stripped');
  assert(!Object.prototype.hasOwnProperty.call(cleanedPayload, 'expirationDate'), 'Top-level undefined expirationDate stripped');
  assert(cleanedPayload.quantity === 0 && cleanedPayload.notes === null, 'Zero and null values preserved');
  assert(cleanedPayload.createdAt === now, 'Date instance preserved intact');
  assert(
    !Object.prototype.hasOwnProperty.call(cleanedPayload.lots[0], 'locationId') &&
      cleanedPayload.lots[0].supplier === 'Newark',
    'Nested undefined fields inside lots array stripped'
  );

  console.log('\n--- 5. Testing Inventory Metrics Isolation Across Same-SKU Suppliers ---');

  const multiSupplierPO: PurchaseOrder = {
    id: 'PO-MULTI-01',
    tenantId: 'test-tenant',
    status: 'ordered',
    supplier: 'Mixed',
    items: savedItems, // 100 of DigiKey, 250 of Mouser (same SKU RES-10K-0805!)
  };

  const legacyPO: PurchaseOrder = {
    id: 'PO-LEGACY-02',
    tenantId: 'test-tenant',
    status: 'ordered',
    supplier: 'Arrow',
    items: [
      {
        partId: '',
        sku: 'RES-10K-0805',
        description: 'Legacy item without partId',
        quantity: 40,
        unitPrice: 0.09,
      },
    ],
  };

  const dkMetrics = calculatePartMetrics(partDigiKey, [multiSupplierPO, legacyPO]);
  const msMetrics = calculatePartMetrics(partMouser, [multiSupplierPO, legacyPO]);
  const arMetrics = calculatePartMetrics(partArrow, [multiSupplierPO, legacyPO]);

  assert(
    dkMetrics.quantityOnOrder === 100,
    `DigiKey part should have 100 on order (no Mouser/Arrow bleed), got ${dkMetrics.quantityOnOrder}`
  );
  assert(
    dkMetrics.activePOs[0]?.supplier === 'DigiKey',
    `DigiKey active PO ref records line-level supplier "DigiKey", got ${dkMetrics.activePOs[0]?.supplier}`
  );
  assert(
    msMetrics.quantityOnOrder === 250,
    `Mouser part should have 250 on order (no DigiKey/Arrow bleed), got ${msMetrics.quantityOnOrder}`
  );
  assert(
    arMetrics.quantityOnOrder === 40,
    `Arrow part should match legacy PO by SKU + supplier (40 on order), got ${arMetrics.quantityOnOrder}`
  );

  console.log('\n--- 6. Testing Scan Resolution with Multi-Supplier Same-SKU Parts ---');

  const scanRes = resolveScanCode('RES-10K-0805', catalog, []);
  assert(scanRes.type === 'part', 'Scanning shared SKU resolves as part');
  assert(
    scanRes.multipleMatches?.parts?.length === 3,
    `Scanning shared SKU surfaces all 3 supplier variants in multipleMatches, got ${scanRes.multipleMatches?.parts?.length}`
  );

  const scanById = resolveScanCode('part-res-mouser', catalog, []);
  assert(
    scanById.type === 'part' &&
      scanById.matchedPart?.id === 'part-res-mouser' &&
      !scanById.multipleMatches,
    'Scanning exact part ID resolves uniquely to Mouser part'
  );

  console.log('\n🎉 ALL MULTI-SUPPLIER SAME-SKU PO TESTS PASSED SUCCESSFULLY!\n');
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
