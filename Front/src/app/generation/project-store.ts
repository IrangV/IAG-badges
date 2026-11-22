import { Project } from './generation';
// Projets conservés sur l’appareil. IndexedDB plutôt que localStorage : photos et images de fond
// dépassent vite les 5 Mo de ce dernier.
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
