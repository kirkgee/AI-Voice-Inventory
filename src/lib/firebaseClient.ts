import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  getFirestore,
  Firestore
} from 'firebase/firestore';
import { getAuth, Auth } from 'firebase/auth';

/**
 * Firebase client SDK configuration.
 * Reads from NEXT_PUBLIC_ env variables.
 */
const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

let app: FirebaseApp;
let db: Firestore;
let auth: Auth;

function createFirestoreInstance(firebaseApp: FirebaseApp): Firestore {
  // Never attempt IndexedDB persistent cache during SSR / non-browser builds
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return initializeFirestore(firebaseApp, {
      localCache: memoryLocalCache(),
    });
  }

  try {
    /**
     * Initialize Firestore with offline persistence enabled.
     * Uses persistentLocalCache with persistentMultipleTabManager to allow
     * concurrent access across multiple tabs.
     */
    return initializeFirestore(firebaseApp, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
        cacheSizeBytes: 50 * 1024 * 1024,
      }),
    });
  } catch (err) {
    // Fallback gracefully in private-browsing or restricted IndexedDB environments
    console.warn('Persistent Firestore cache unavailable, falling back to memory cache:', err);
    try {
      return initializeFirestore(firebaseApp, {
        localCache: memoryLocalCache(),
      });
    } catch {
      return getFirestore(firebaseApp);
    }
  }
}

if (!getApps().length) {
  app = initializeApp(firebaseConfig);
  db = createFirestoreInstance(app);
  auth = getAuth(app);
} else {
  app = getApp();
  db = getFirestore(app);
  auth = getAuth(app);
}

export { app, db, auth };
