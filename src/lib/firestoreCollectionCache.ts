import {
  collection,
  query,
  where,
  onSnapshot,
  QueryConstraint,
  Timestamp,
  Firestore,
  FirestoreError,
  Unsubscribe,
  QuerySnapshot,
  DocumentData,
} from 'firebase/firestore';

export interface CollectionCacheSnapshot<T = any> {
  data: T[];
  loading: boolean;
  error: Error | null;
  fromCache: boolean;
  hasPendingWrites: boolean;
}

type CacheListener<T = any> = (state: CollectionCacheSnapshot<T>) => void;

interface CacheEntry<T = any> {
  key: string;
  docsMap: Map<string, T>;
  state: CollectionCacheSnapshot<T>;
  listeners: Set<CacheListener<T>>;
  unsubscribeFirestore: Unsubscribe | null;
  teardownTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Grace period (ms) to keep a Firestore listener warm after its last React consumer
 * unmounts. Prevents IndexedDB/WebChannel thrashing when users rapidly switch screens.
 */
export const LISTENER_TEARDOWN_GRACE_MS = 15_000;

/**
 * Fast recursive sanitizer that converts Firestore Timestamps to ISO strings while
 * avoiding unnecessary allocations for primitive values (including large base64 strings).
 */
export function sanitizeFirestoreValue(value: any): any {
  if (value === null || value === undefined) return value;

  const t = typeof value;
  if (t !== 'object') return value;

  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value.toDate === 'function' && typeof value.seconds === 'number') {
    return value.toDate().toISOString();
  }

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const orig = value[i];
      const next = sanitizeFirestoreValue(orig);
      if (next !== orig) changed = true;
      mapped[i] = next;
    }
    return changed ? mapped : value;
  }

  let changed = false;
  const keys = Object.keys(value);
  const out: Record<string, any> = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const orig = value[k];
    const next = sanitizeFirestoreValue(orig);
    if (next !== orig) changed = true;
    out[k] = next;
  }
  return changed ? out : value;
}

/**
 * Apply incremental Firestore snapshot changes to an existing doc map.
 * Only newly added or modified documents are sanitized, eliminating O(N) full-collection
 * re-cloning on every snapshot or metadata tick.
 */
export function applyIncrementalDocChanges<T extends { id: string }>(
  docsMap: Map<string, T>,
  changes: Array<{ type: 'added' | 'modified' | 'removed'; id: string; rawData?: DocumentData }>,
  currentData: T[],
  initialized: boolean
): { data: T[]; changed: boolean } {
  if (initialized && changes.length === 0) {
    return { data: currentData, changed: false };
  }

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (change.type === 'removed') {
      docsMap.delete(change.id);
    } else if (change.rawData !== undefined) {
      const sanitizedFields = sanitizeFirestoreValue(change.rawData);
      docsMap.set(change.id, { id: change.id, ...sanitizedFields } as T);
    }
  }

  return { data: Array.from(docsMap.values()), changed: true };
}

/**
 * Builds a stable string key for a collection + tenant + optional constraints.
 */
export function buildCollectionCacheKey(
  collectionName: string,
  tenantId: string,
  constraintKey: string = ''
): string {
  return `${collectionName}::${tenantId}::${constraintKey}`;
}

/**
 * Reference-counted Firestore collection subscription manager.
 * Deduplicates identical `onSnapshot` queries across hubs/components and keeps
 * listeners warm during rapid tab switches so screens render immediately without
 * freezing or crashing IndexedDB.
 */
export class FirestoreCollectionCacheManager {
  private entries = new Map<string, CacheEntry<any>>();
  private graceMs: number;

  constructor(graceMs: number = LISTENER_TEARDOWN_GRACE_MS) {
    this.graceMs = graceMs;
  }

  public getSnapshot<T>(key: string): CollectionCacheSnapshot<T> | null {
    const entry = this.entries.get(key);
    return entry ? (entry.state as CollectionCacheSnapshot<T>) : null;
  }

  public getActiveEntryCount(): number {
    return this.entries.size;
  }

  public subscribe<T extends { id?: string }>(
    options: {
      collectionName: string;
      tenantId: string;
      db?: Firestore;
      queryConstraints?: QueryConstraint[];
      constraintKey?: string;
    },
    listener: CacheListener<T>,
    /** Optional custom subscribe implementation for unit testing */
    customAttach?: (
      onData: (
        changes: Array<{ type: 'added' | 'modified' | 'removed'; id: string; rawData?: DocumentData }>,
        meta: { fromCache: boolean; hasPendingWrites: boolean }
      ) => void,
      onError: (err: Error) => void
    ) => Unsubscribe
  ): () => void {
    const { collectionName, tenantId, db, queryConstraints = [], constraintKey = '' } = options;
    const key = buildCollectionCacheKey(collectionName, tenantId, constraintKey);

    let entry = this.entries.get(key) as CacheEntry<T> | undefined;

    if (!entry) {
      entry = {
        key,
        docsMap: new Map<string, T>(),
        state: {
          data: [],
          loading: true,
          error: null,
          fromCache: false,
          hasPendingWrites: false,
        },
        listeners: new Set(),
        unsubscribeFirestore: null,
        teardownTimer: null,
      };
      this.entries.set(key, entry);
      this.attachFirestoreListener(entry, collectionName, tenantId, queryConstraints, db, customAttach);
    } else if (entry.teardownTimer !== null) {
      clearTimeout(entry.teardownTimer);
      entry.teardownTimer = null;
    }

    entry.listeners.add(listener);
    // Deliver current warm state immediately to the newly mounted subscriber
    listener(entry.state);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;

      const current = this.entries.get(key);
      if (!current) return;

      current.listeners.delete(listener);
      if (current.listeners.size === 0 && current.teardownTimer === null) {
        if (this.graceMs <= 0) {
          this.destroyEntry(key);
        } else {
          current.teardownTimer = setTimeout(() => {
            this.destroyEntry(key);
          }, this.graceMs);
        }
      }
    };
  }

  private attachFirestoreListener<T>(
    entry: CacheEntry<T>,
    collectionName: string,
    tenantId: string,
    queryConstraints: QueryConstraint[],
    firestoreDb?: Firestore,
    customAttach?: (
      onData: (
        changes: Array<{ type: 'added' | 'modified' | 'removed'; id: string; rawData?: DocumentData }>,
        meta: { fromCache: boolean; hasPendingWrites: boolean }
      ) => void,
      onError: (err: Error) => void
    ) => Unsubscribe
  ) {
    let initialized = false;

    const handleDelta = (
      changes: Array<{ type: 'added' | 'modified' | 'removed'; id: string; rawData?: DocumentData }>,
      meta: { fromCache: boolean; hasPendingWrites: boolean }
    ) => {
      const { data: nextData, changed } = applyIncrementalDocChanges(
        entry.docsMap as Map<string, any>,
        changes,
        entry.state.data as any[],
        initialized
      );
      initialized = true;

      const metaChanged =
        entry.state.loading ||
        entry.state.error !== null ||
        entry.state.fromCache !== meta.fromCache ||
        entry.state.hasPendingWrites !== meta.hasPendingWrites;

      if (!changed && !metaChanged) return;

      entry.state = {
        data: nextData as T[],
        loading: false,
        error: null,
        fromCache: meta.fromCache,
        hasPendingWrites: meta.hasPendingWrites,
      };
      this.notifyListeners(entry);
    };

    const handleError = (err: Error) => {
      entry.state = {
        ...entry.state,
        error: err,
        loading: false,
      };
      this.notifyListeners(entry);
    };

    if (customAttach) {
      entry.unsubscribeFirestore = customAttach(handleDelta, handleError);
      return;
    }

    if (!firestoreDb) {
      handleError(new Error('Firestore instance not provided to collection cache'));
      return;
    }

    try {
      const colRef = collection(firestoreDb, collectionName);
      const q = query(colRef, where('tenantId', '==', tenantId), ...queryConstraints);

      entry.unsubscribeFirestore = onSnapshot(
        q,
        (snapshot: QuerySnapshot<DocumentData>) => {
          const docChanges = snapshot.docChanges();
          const mappedChanges = docChanges.map(change => ({
            type: change.type,
            id: change.doc.id,
            rawData: change.type === 'removed' ? undefined : change.doc.data(),
          }));

          // On first snapshot, if docChanges is empty (empty collection), ensure initialized flips
          if (!initialized && mappedChanges.length === 0 && !snapshot.empty) {
            snapshot.forEach(docSnap => {
              mappedChanges.push({
                type: 'added',
                id: docSnap.id,
                rawData: docSnap.data(),
              });
            });
          }

          handleDelta(mappedChanges, {
            fromCache: snapshot.metadata.fromCache,
            hasPendingWrites: snapshot.metadata.hasPendingWrites,
          });
        },
        (err: FirestoreError) => {
          console.error(`Error fetching collection ${collectionName}:`, err);
          handleError(new Error(err.message));
        }
      );
    } catch (err: any) {
      console.error(`Failed to attach Firestore listener for ${collectionName}:`, err);
      handleError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private notifyListeners<T>(entry: CacheEntry<T>) {
    const state = entry.state;
    entry.listeners.forEach(cb => {
      try {
        cb(state);
      } catch (err) {
        console.error(`Error in collection listener for ${entry.key}:`, err);
      }
    });
  }

  private destroyEntry(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.listeners.size > 0) {
      entry.teardownTimer = null;
      return;
    }
    if (entry.teardownTimer !== null) {
      clearTimeout(entry.teardownTimer);
      entry.teardownTimer = null;
    }
    if (entry.unsubscribeFirestore) {
      try {
        entry.unsubscribeFirestore();
      } catch {
        // ignore unsubscribe errors
      }
      entry.unsubscribeFirestore = null;
    }
    entry.docsMap.clear();
    this.entries.delete(key);
  }

  public clearAll() {
    for (const key of Array.from(this.entries.keys())) {
      const entry = this.entries.get(key);
      if (entry) {
        entry.listeners.clear();
        this.destroyEntry(key);
      }
    }
  }
}

export const firestoreCollectionCache = new FirestoreCollectionCacheManager();
