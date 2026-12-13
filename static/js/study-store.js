// Only explicitly saved guided lessons enter this database. No file uploads or general chat.
AXIOM.studyStore = (() => {
    let connection;
    async function transaction(mode, fn) {
        connection ??= new Promise((resolve, reject) => {
            const open = indexedDB.open('axiom-lessons', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('lessons', { keyPath: 'id' });
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        const db = await connection;
        return new Promise((resolve, reject) => {
            const tx = db.transaction('lessons', mode);
            const result = fn(tx.objectStore('lessons'));
            tx.oncomplete = () => resolve(result?.result);
            tx.onabort = () => reject(tx.error);
        });
    }
    return {
        async recent() {
            const all = await transaction('readonly', (s) => s.getAll());
            const cutoff = Date.now() - 30 * 86400000;
            const old = all.filter((x) => x.updated < cutoff);
            if (old.length) await transaction('readwrite', (s) => old.forEach((x) => s.delete(x.id)));
            return all.filter((x) => x.updated >= cutoff).sort((a, b) => b.updated - a.updated);
        },
        save(record) {
            return transaction('readwrite', (s) => s.put(record));
        },
        remove(id) {
            return transaction('readwrite', (s) => s.delete(id));
        },
        clear() {
            return transaction('readwrite', (s) => s.clear());
        },
    };
})();
