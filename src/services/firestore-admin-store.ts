import { getAdminDb } from '@/lib/firebase-admin';
import { SportKey, SportState } from '@/services/firestore-types';

const MAX_BATCH_SIZE = 400;

/** Drop undefined at every depth: one missing injury returnDate used to fail the whole NFL sync. */
export function sanitizeForFirestore<T extends Record<string, unknown>>(obj: T): T {
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(v => (v === undefined ? null : clean(v)));
    if (value && typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value; // Date, Timestamp, FieldValue
      return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clean(v)]));
    }
    return value;
  };
  return clean(obj) as T;
}

export async function getSportState(sport: SportKey): Promise<SportState | null> {
  const adminDb = getAdminDb();
  const ref = adminDb.collection('sports').doc(sport);
  const snap = await ref.get();
  if (!snap.exists) return null;
  return snap.data() as SportState;
}

export async function setSportState(sport: SportKey, state: SportState): Promise<void> {
  const adminDb = getAdminDb();
  const ref = adminDb.collection('sports').doc(sport);
  await ref.set(sanitizeForFirestore(state as Record<string, unknown>), { merge: true });
}

export async function getDocsMap<T>(
  sport: SportKey,
  subcollection: string
): Promise<Record<string, T>> {
  const adminDb = getAdminDb();
  const ref = adminDb.collection('sports').doc(sport).collection(subcollection);
  const snap = await ref.get();
  const data: Record<string, T> = {};
  for (const docSnap of snap.docs) {
    data[docSnap.id] = docSnap.data() as T;
  }
  return data;
}

export async function getDocsList<T>(
  sport: SportKey,
  subcollection: string
): Promise<Array<T & { id: string }>> {
  const adminDb = getAdminDb();
  const ref = adminDb.collection('sports').doc(sport).collection(subcollection);
  const snap = await ref.get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as T) }));
}

export async function saveDocsBatch<T extends Record<string, unknown>>(
  sport: SportKey,
  subcollection: string,
  docs: Array<{ id: string; data: T }>
): Promise<void> {
  if (docs.length === 0) return;
  const adminDb = getAdminDb();
  for (let i = 0; i < docs.length; i += MAX_BATCH_SIZE) {
    const batch = adminDb.batch();
    const slice = docs.slice(i, i + MAX_BATCH_SIZE);
    for (const item of slice) {
      const ref = adminDb.collection('sports').doc(sport).collection(subcollection).doc(item.id);
      batch.set(ref, sanitizeForFirestore(item.data), { merge: true });
    }
    await batch.commit();
  }
}

export async function deleteDocsBatch(
  sport: SportKey,
  subcollection: string,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return;
  const adminDb = getAdminDb();
  for (let i = 0; i < ids.length; i += MAX_BATCH_SIZE) {
    const batch = adminDb.batch();
    for (const id of ids.slice(i, i + MAX_BATCH_SIZE)) {
      batch.delete(adminDb.collection('sports').doc(sport).collection(subcollection).doc(id));
    }
    await batch.commit();
  }
}
