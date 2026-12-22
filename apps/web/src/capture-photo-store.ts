// Only a tab's session storage holds the random handle to a selection. Closed
// tabs can leave unreachable bytes behind, so sweep expired entries on startup.
const storeName = "photos";

async function transact<T>(run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("booze-capture-drafts", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(storeName).createIndex("expires", "expires");
    };
    open.addEventListener("error", () => {
      reject(open.error ?? new Error("Photo store unavailable"));
    });
    open.addEventListener("success", () => {
      resolve(open.result);
    });
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, "readwrite");
      const request = run(transaction.objectStore(storeName));
      transaction.addEventListener("complete", () => {
        resolve(request.result);
      });
      transaction.addEventListener("abort", () => {
        reject(transaction.error ?? new Error("Photo transaction failed"));
      });
    });
  } finally {
    db.close();
  }
}

export async function purgeExpiredPhotos(): Promise<void> {
  try {
    await transact((store) => {
      const request = store.index("expires").openKeyCursor(IDBKeyRange.upperBound(Date.now()));
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor !== null) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      return request;
    });
  } catch {
    // Browser storage may be blocked or temporarily unavailable.
  }
}

export async function deletePhotos(id: string): Promise<void> {
  try {
    await transact((store) => store.delete(id));
  } catch {
    // The session handle has already been removed. Expiry cleanup retries later.
  }
}

export async function savePhotos(id: string, files: readonly File[]): Promise<void> {
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  await transact((store) => store.put({ expires, files }, id));
}

export class PhotoSelectionUnavailable extends Error {}

export async function loadPhotos(id: string): Promise<readonly File[]> {
  const entry: unknown = await transact((store) => store.get(id));
  if (
    typeof entry === "object" &&
    entry !== null &&
    "expires" in entry &&
    typeof entry.expires === "number" &&
    entry.expires > Date.now() &&
    "files" in entry &&
    Array.isArray(entry.files) &&
    entry.files.length > 0 &&
    entry.files.every((file): file is File => file instanceof File)
  )
    return entry.files;
  throw new PhotoSelectionUnavailable("Photo selection is unavailable.");
}
