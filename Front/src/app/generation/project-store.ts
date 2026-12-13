import { Project } from './generation';
// Projects kept on the device. IndexedDB rather than localStorage: photos and background images
// quickly exceed the latter's 5 MB.
export interface StoredProject extends Project {
  updatedAt: number;
}
const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('eventflow', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction('projects', mode).objectStore('projects'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
export const projectStore = {
  list: () => run<StoredProject[]>('readonly', (store) => store.getAll()),
  get: (id: string) => run<StoredProject | undefined>('readonly', (store) => store.get(id)),
  put: (project: Project) =>
    run('readwrite', (store) => store.put({ ...project, updatedAt: Date.now() })),
  delete: (id: string) => run('readwrite', (store) => store.delete(id)),
};
