/**
 * Stands in for the HTTP API on GitHub Pages: app.js finds window.expimTransport
 * and sends its requests here, and they are answered by Python in a Web Worker.
 */
(() => {
  const LOAD_ERROR = 'Не удалось загрузить Python в браузер. Проверьте соединение и повторите.';
  const pending = new Map(); // request id -> resolve function of its promise
  let lastId = 0;
  let worker = null;

  function startWorker() {
    worker = new Worker('worker.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.failure) return stopWorker(data.failure);
      pending.get(data.id)(data.response);
      pending.delete(data.id);
    };
    worker.onerror = (event) => stopWorker(event.message || 'worker.js did not load');
  }

  /** Python did not start. The UI offers a retry on 503, and that request starts a new worker. */
  function stopWorker(reason) {
    console.error('Python did not start:', reason);
    worker.terminate();
    worker = null;
    pending.forEach((resolve) => resolve({ status: 503, body: { detail: LOAD_ERROR } }));
    pending.clear();
  }

  window.expimTransport = (method, path, body) => new Promise((resolve) => {
    if (!worker) startWorker();
    lastId += 1;
    pending.set(lastId, resolve);
    worker.postMessage({ id: lastId, method, path, body: JSON.stringify(body) ?? '' });
  });
})();
