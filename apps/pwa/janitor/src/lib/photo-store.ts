// Photos waiting to be sent live here and nowhere else: IndexedDB on this phone
// (never sessionStorage or localStorage, which hold text only). A blob is deleted
// once the server has confirmed it, when its job is refused, on sign-out, on
// session end, when a different person signs in and when no waiting job names it
// (`purgeUnreferencedPhotos`). Photos are personal data (#3225 option A): nothing
// here leaves the phone except through the upload route.

export interface StoredPhoto {
  readonly blob: Blob;
  readonly id: string;
  readonly ownerId: string;
  readonly storedAt: string;
}

export interface PhotoStore {
  /** Everything held, without the bytes' content (for counts and purging). */
  all: () => Promise<readonly { id: string; ownerId: string; size: number }[]>;
  clear: () => Promise<void>;
  get: (id: string) => Promise<StoredPhoto | undefined>;
  put: (photo: StoredPhoto) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** What one phone keeps waiting: counts and bytes, so a full store can say so. */
export const MAX_WAITING_PHOTOS = 15;
export const MAX_WAITING_BYTES = 30 * 1024 * 1024;
/** The API's own cap on photos for one visit or report. */
export const MAX_PHOTOS_PER_RECORD = 5;

const DB_NAME = "janitor-photos";
const STORE = "photos";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DB_NAME, 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(STORE, { keyPath: "id" });
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await open();
  try {
    return await request(run(db.transaction(STORE, mode).objectStore(STORE)));
  } finally {
    db.close();
  }
}

/** The phone's IndexedDB. An unavailable database throws; callers say the photo cannot be kept. */
export const indexedDbPhotos: PhotoStore = {
  async all() {
    const rows = await withStore<StoredPhoto[]>("readonly", (s) => s.getAll());
    return rows.map((row) => ({
      id: row.id,
      ownerId: row.ownerId,
      size: row.blob.size,
    }));
  },
  async clear() {
    await withStore("readwrite", (s) => s.clear());
  },
  get: (id) => withStore<StoredPhoto | undefined>("readonly", (s) => s.get(id)),
  async put(photo) {
    await withStore("readwrite", (s) => s.put(photo));
  },
  async remove(id) {
    await withStore("readwrite", (s) => s.delete(id));
  },
};

/** A store in memory, for tests and for a phone with no IndexedDB. */
export function memoryPhotos(): PhotoStore {
  const held = new Map<string, StoredPhoto>();
  return {
    all: () =>
      Promise.resolve(
        [...held.values()].map((p) => ({
          id: p.id,
          ownerId: p.ownerId,
          size: p.blob.size,
        }))
      ),
    clear: () => {
      held.clear();
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(held.get(id)),
    put: (photo) => {
      held.set(photo.id, photo);
      return Promise.resolve();
    },
    remove: (id) => {
      held.delete(id);
      return Promise.resolve();
    },
  };
}

/** Whether one more photo of `size` bytes fits what this phone may keep waiting. */
export async function hasRoomFor(
  store: PhotoStore,
  size: number
): Promise<boolean> {
  const held = await store.all();
  return (
    held.length < MAX_WAITING_PHOTOS &&
    held.reduce((total, p) => total + p.size, 0) + size <= MAX_WAITING_BYTES
  );
}

/** Deletes blobs no waiting job names (an expired or dismissed job leaves one behind). */
export async function purgeUnreferencedPhotos(
  store: PhotoStore,
  referenced: ReadonlySet<string>
): Promise<void> {
  for (const photo of await store.all()) {
    if (!referenced.has(photo.id)) {
      await store.remove(photo.id);
    }
  }
}
