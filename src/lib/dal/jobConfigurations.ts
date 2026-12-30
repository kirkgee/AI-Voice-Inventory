import { db } from '@/lib/firebaseClient';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  serverTimestamp,
  Unsubscribe,
  DocumentData,
  QuerySnapshot,
} from 'firebase/firestore';
import { JobModelConfig } from '@/types/jobModels';
import { getDefaultJobModelPresets } from '@/lib/presets/defaultJobModels';

const COLLECTION_NAME = 'jobConfigurations';

// Prevent concurrent or repeated preset seeding loops for the same tenant
const seededOrInFlightTenants = new Set<string>();

function mapDocToConfig(docId: string, data: DocumentData): JobModelConfig {
  return {
    id: docId,
    ...data,
  } as JobModelConfig;
}

function getLocalFallbackPresets(tenantId: string): JobModelConfig[] {
  return getDefaultJobModelPresets(tenantId).map(preset => ({
    id: `preset-${preset.code.toLowerCase()}`,
    ...preset,
  }));
}

/**
 * Gets all job model configurations for a tenant.
 */
export async function getAll(tenantId: string): Promise<JobModelConfig[]> {
  const q = query(collection(db, COLLECTION_NAME), where('tenantId', '==', tenantId));
  const snapshot = await getDocs(q);
  const configs = snapshot.docs.map(d => mapDocToConfig(d.id, d.data()));

  // If none exist for this tenant, automatically seed presets once
  if (configs.length === 0 && !seededOrInFlightTenants.has(tenantId)) {
    seededOrInFlightTenants.add(tenantId);
    return await seedDefaultPresets(tenantId);
  }

  return configs.length > 0 ? configs : getLocalFallbackPresets(tenantId);
}

/**
 * Subscribes to all job model configurations for a tenant in real-time.
 */
export function subscribeAll(
  tenantId: string,
  callback: (configs: JobModelConfig[], metadata: { fromCache: boolean; hasPendingWrites: boolean }) => void
): Unsubscribe {
  let active = true;
  const q = query(collection(db, COLLECTION_NAME), where('tenantId', '==', tenantId));
  const unsub = onSnapshot(
    q,
    async (snapshot: QuerySnapshot<DocumentData>) => {
      if (!active) return;

      if (snapshot.empty) {
        // Avoid seeding duplicates while waiting on server or if already seeded/in-flight
        if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && !seededOrInFlightTenants.has(tenantId)) {
          seededOrInFlightTenants.add(tenantId);
          try {
            const seeded = await seedDefaultPresets(tenantId);
            if (active) {
              callback(seeded, { fromCache: false, hasPendingWrites: false });
            }
          } catch {
            if (active) {
              callback(getLocalFallbackPresets(tenantId), { fromCache: true, hasPendingWrites: false });
            }
          }
          return;
        }
        // Provide local fallback presets while offline or after failed remote write
        callback(getLocalFallbackPresets(tenantId), {
          fromCache: snapshot.metadata.fromCache,
          hasPendingWrites: snapshot.metadata.hasPendingWrites,
        });
        return;
      }

      const configs = snapshot.docs.map(d => mapDocToConfig(d.id, d.data()));
      callback(configs, {
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites,
      });
    },
    (err) => {
      console.warn('Error subscribing to jobConfigurations, falling back to local presets:', err);
      if (active) {
        callback(getLocalFallbackPresets(tenantId), {
          fromCache: true,
          hasPendingWrites: false,
        });
      }
    }
  );

  return () => {
    active = false;
    unsub();
  };
}

/**
 * Gets a single job model configuration by ID.
 */
export async function getById(tenantId: string, id: string): Promise<JobModelConfig | null> {
  const docRef = doc(db, COLLECTION_NAME, id);
  const snapshot = await getDoc(docRef);
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  if (data.tenantId !== tenantId) return null;
  return mapDocToConfig(snapshot.id, data);
}

/**
 * Creates a new job model configuration.
 */
export async function create(
  tenantId: string,
  data: Omit<JobModelConfig, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  const docRef = await addDoc(collection(db, COLLECTION_NAME), {
    ...data,
    tenantId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return docRef.id;
}

/**
 * Updates an existing job model configuration.
 */
export async function update(
  tenantId: string,
  id: string,
  data: Partial<JobModelConfig>
): Promise<void> {
  const docRef = doc(db, COLLECTION_NAME, id);
  await updateDoc(docRef, {
    ...data,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Deletes a job model configuration.
 */
export async function deleteConfig(tenantId: string, id: string): Promise<void> {
  const docRef = doc(db, COLLECTION_NAME, id);
  await deleteDoc(docRef);
}

/**
 * Seeds built-in industry job model presets for a tenant.
 */
export async function seedDefaultPresets(tenantId: string): Promise<JobModelConfig[]> {
  const presets = getDefaultJobModelPresets(tenantId);
  const results: JobModelConfig[] = [];

  for (const preset of presets) {
    try {
      const docRef = await addDoc(collection(db, COLLECTION_NAME), {
        ...preset,
        tenantId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      results.push({
        id: docRef.id,
        ...preset,
      });
    } catch (e) {
      console.warn('Could not seed preset to remote Firestore, using local preset copy', e);
      results.push({
        id: `preset-${preset.code.toLowerCase()}`,
        ...preset,
      });
    }
  }

  return results;
}
