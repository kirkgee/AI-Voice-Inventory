/**
 * Verification tests for the Shared Firestore Collection Cache & Stability Engine
 * Covers listener deduplication, rapid screen-switch grace period, incremental docChanges,
 * and zero-copy primitive sanitization.
 */

import {
  FirestoreCollectionCacheManager,
  sanitizeFirestoreValue,
  applyIncrementalDocChanges,
} from '../src/lib/firestoreCollectionCache';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${msg}`);
    process.exit(1);
  }
  console.log(`✓ ${msg}`);
}

async function runTests() {
  console.log('\n--- 1. Testing Fast Zero-Copy Firestore Sanitizer ---');

  const largePayload = {
    sku: 'PRT-1001',
    description: 'Bearing',
    invoiceImageDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(200_000),
    nested: { count: 42, tags: ['a', 'b'] },
  };
  const sameRef = sanitizeFirestoreValue(largePayload);
  assert(
    sameRef === largePayload,
    'Plain objects without Timestamps return the exact same reference (zero cloning)'
  );

  const fakeTimestamp = {
    seconds: 1700000000,
    toDate: () => new Date('2026-12-30T12:00:00.000Z'),
  };
  const withTimestamp = {
    sku: 'PRT-1002',
    createdAt: fakeTimestamp,
    lots: [{ lotNumber: 'LOT-1', receivedAt: fakeTimestamp }],
  };
  const sanitized = sanitizeFirestoreValue(withTimestamp);
  assert(
    sanitized !== withTimestamp &&
      sanitized.createdAt === '2026-12-30T12:00:00.000Z' &&
      sanitized.lots[0].receivedAt === '2026-12-30T12:00:00.000Z',
    'Recursively converts Timestamp-like objects to ISO strings'
  );

  console.log('\n--- 2. Testing Incremental docChanges Application ---');

  const docsMap = new Map<string, any>();
  const first = applyIncrementalDocChanges(
    docsMap,
    [
      { type: 'added', id: 'p1', rawData: { sku: 'A-1', qty: 5 } },
      { type: 'added', id: 'p2', rawData: { sku: 'B-2', qty: 10 } },
    ],
    [],
    false
  );
  assert(first.changed && first.data.length === 2, 'Initial delta populates 2 documents');

  const noOp = applyIncrementalDocChanges(docsMap, [], first.data, true);
  assert(
    !noOp.changed && noOp.data === first.data,
    'Empty docChanges preserves exact array reference (prevents wasted re-renders)'
  );

  const modified = applyIncrementalDocChanges(
    docsMap,
    [{ type: 'modified', id: 'p1', rawData: { sku: 'A-1', qty: 8 } }],
    first.data,
    true
  );
  assert(
    modified.changed &&
      modified.data.length === 2 &&
      modified.data.find((d) => d.id === 'p1')?.qty === 8,
    'Modified delta updates only the modified document'
  );

  const removed = applyIncrementalDocChanges(
    docsMap,
    [{ type: 'removed', id: 'p2' }],
    modified.data,
    true
  );
  assert(
    removed.changed && removed.data.length === 1 && removed.data[0].id === 'p1',
    'Removed delta deletes only the removed document'
  );

  console.log('\n--- 3. Testing Listener Deduplication & Rapid Screen-Switch Grace Period ---');

  const cache = new FirestoreCollectionCacheManager(80); // 80ms grace period for fast test
  let attachCount = 0;
  let detachCount = 0;
  let emitDelta: any = null;

  const customAttach = (onData: any) => {
    attachCount++;
    emitDelta = onData;
    return () => {
      detachCount++;
    };
  };

  let receivedA: any[] = [];
  let receivedB: any[] = [];

  const unsubA = cache.subscribe(
    { collectionName: 'parts', tenantId: 't1' },
    (snap) => {
      receivedA = snap.data;
    },
    customAttach
  );

  emitDelta(
    [{ type: 'added', id: 'part-1', rawData: { sku: 'SKU-1' } }],
    { fromCache: false, hasPendingWrites: false }
  );

  assert(attachCount === 1, 'First subscriber attaches 1 Firestore listener');
  assert(receivedA.length === 1, 'First subscriber receives initial data');

  // Rapidly unmount Screen A and mount Screen B (simulating fast tab clicks)
  unsubA();
  assert(detachCount === 0, 'Unmounting Screen A does NOT tear down listener during grace period');

  const unsubB = cache.subscribe(
    { collectionName: 'parts', tenantId: 't1' },
    (snap) => {
      receivedB = snap.data;
    },
    customAttach
  );

  assert(attachCount === 1, 'Rapidly mounting Screen B reuses warm listener (0 extra attaches)');
  assert(
    receivedB.length === 1 && receivedB[0].sku === 'SKU-1',
    'Screen B receives warm cached data immediately on mount'
  );

  // Rapidly click back and forth 20 times
  for (let i = 0; i < 20; i++) {
    unsubB();
    const tmp = cache.subscribe(
      { collectionName: 'parts', tenantId: 't1' },
      () => {},
      customAttach
    );
    tmp();
  }
  assert(
    attachCount === 1 && detachCount === 0,
    '20 rapid screen switches cause ZERO Firestore listener churn'
  );

  // Wait for grace period to expire after all subscribers unmount
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert(detachCount === 1, 'Listener cleanly detaches after grace period expires');
  assert(cache.getActiveEntryCount() === 0, 'Cache entry cleaned up after grace period');

  cache.clearAll();
  console.log('\n🎉 ALL STABILITY & FIRESTORE CACHE TESTS PASSED SUCCESSFULLY!\n');
}

runTests().catch((err) => {
  console.error('Stability test failed:', err);
  process.exit(1);
});
