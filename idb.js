/* Espejo de la lista en IndexedDB: el service worker no puede leer localStorage,
   así que guardamos aquí lo justo para revisar fechas y avisar.
   En 'imgs' queda la fecha de cada portada cacheada, para refrescarla cada día. */
(function (scope) {
  const DB_NAME = 'myalist';
  const STORE = 'animes';
  const STORE_IMG = 'imgs';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
        if (!db.objectStoreNames.contains(STORE_IMG)) db.createObjectStore(STORE_IMG, { keyPath: 'url' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  scope.mirror = {
    async putAll(entries) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        store.clear();
        entries.forEach((e) => store.put(e));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async getAll() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    },
    async markImg(url) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_IMG, 'readwrite');
        tx.objectStore(STORE_IMG).put({ url, at: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async imgAt(url) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_IMG, 'readonly');
        const req = tx.objectStore(STORE_IMG).get(url);
        req.onsuccess = () => resolve(req.result?.at || 0);
        req.onerror = () => reject(tx.error);
      });
    }
  };
})(self);
