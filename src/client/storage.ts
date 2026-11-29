// Kleine IndexedDB-Ablage für ROM und Spielstand (bleibt nur in diesem Browser).
const DB = 'soullink';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function putFile(key: string, value: { name: string; data: ArrayBuffer }) {
  const d = await db();
  return new Promise<void>((res, rej) => {
    const tx = d.transaction('files', 'readwrite');
    tx.objectStore('files').put(value, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
export async function getFile(key: string): Promise<{ name: string; data: ArrayBuffer } | undefined> {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction('files').objectStore('files').get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function delFile(key: string) {
  const d = await db();
  d.transaction('files', 'readwrite').objectStore('files').delete(key);
}
export async function listKeys(): Promise<string[]> {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction('files').objectStore('files').getAllKeys();
    r.onsuccess = () => res(r.result.map(String));
    r.onerror = () => rej(r.error);
  });
}
