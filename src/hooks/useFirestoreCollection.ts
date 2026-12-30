import { useState, useEffect, useMemo, useRef } from 'react';
import { QueryConstraint } from 'firebase/firestore';
import { db } from '@/lib/firebaseClient';
import {
  buildCollectionCacheKey,
  CollectionCacheSnapshot,
  firestoreCollectionCache,
} from '@/lib/firestoreCollectionCache';

export interface UseFirestoreCollectionOptions {
  collectionName: string;
  tenantId: string;
  queryConstraints?: QueryConstraint[];
  enabled?: boolean;
}

export interface UseFirestoreCollectionReturn<T> {
  data: T[];
  loading: boolean;
  error: Error | null;
  fromCache: boolean;
  hasPendingWrites: boolean;
}

const EMPTY_CONSTRAINTS: QueryConstraint[] = [];

function serializeConstraints(constraints: QueryConstraint[]): string {
  if (!constraints || constraints.length === 0) return '';
  try {
    return JSON.stringify(constraints);
  } catch {
    return String(constraints.length);
  }
}

const EMPTY_SNAPSHOT: CollectionCacheSnapshot<any> = {
  data: [],
  loading: false,
  error: null,
  fromCache: false,
  hasPendingWrites: false,
};

/**
 * Reusable React hook for subscribing to any Firestore collection with
 * shared reference-counted listeners, incremental updates, and rapid-navigation
 * caching so screen switches stay instant and never thrash IndexedDB.
 */
export function useFirestoreCollection<T>({
  collectionName,
  tenantId,
  queryConstraints = EMPTY_CONSTRAINTS,
  enabled = true,
}: UseFirestoreCollectionOptions): UseFirestoreCollectionReturn<T> {
  const constraintKey = useMemo(
    () => serializeConstraints(queryConstraints),
    [queryConstraints]
  );

  // Keep latest constraints array in a ref tied to constraintKey stability
  const constraintsRef = useRef<QueryConstraint[]>(queryConstraints);
  constraintsRef.current = queryConstraints;

  const cacheKey = useMemo(
    () => buildCollectionCacheKey(collectionName, tenantId, constraintKey),
    [collectionName, tenantId, constraintKey]
  );

  const [snapshot, setSnapshot] = useState<CollectionCacheSnapshot<T>>(() => {
    if (!enabled || !tenantId) {
      return EMPTY_SNAPSHOT as CollectionCacheSnapshot<T>;
    }
    const warm = firestoreCollectionCache.getSnapshot<T>(cacheKey);
    if (warm) return warm;
    return {
      data: [],
      loading: true,
      error: null,
      fromCache: false,
      hasPendingWrites: false,
    };
  });

  useEffect(() => {
    if (!enabled || !tenantId) {
      setSnapshot(EMPTY_SNAPSHOT as CollectionCacheSnapshot<T>);
      return;
    }

    const unsubscribe = firestoreCollectionCache.subscribe<T & { id?: string }>(
      {
        collectionName,
        tenantId,
        db,
        queryConstraints: constraintsRef.current,
        constraintKey,
      },
      (nextState) => {
        setSnapshot(nextState as CollectionCacheSnapshot<T>);
      }
    );

    return unsubscribe;
  }, [collectionName, tenantId, constraintKey, enabled]);

  return snapshot;
}
