/** Runs the Python code of the app in the background, so the page stays responsive. */

/** Pyodide only logs a failed download of its WebAssembly binary and then waits forever. */
function watchWasmFailure() {
  const { instantiateStreaming } = WebAssembly;
  return new Promise((_, reject) => {
    WebAssembly.instantiateStreaming = async (...args) => {
      try {
        return await instantiateStreaming(...args);
      } catch (error) {
        reject(error);
        throw error;
      }
    };
  });
}

async function startPython() {
  const [{ loadPyodide }, sources] = await Promise.all([
    import('./pyodide/pyodide.mjs'),
    fetch('app.zip').then((response) => {
      if (!response.ok) throw new Error(`app.zip: HTTP ${response.status}`);
      return response.arrayBuffer();
    }),
  ]);
  const wasmFailure = watchWasmFailure();
  const pyodide = await Promise.race([loadPyodide({ packages: ['pydantic'] }), wasmFailure]);
  pyodide.unpackArchive(sources, 'zip');
  return pyodide.pyimport('adapter').handle;
}

const python = startPython();

self.onmessage = async ({ data: { id, method, path, body } }) => {
  let handle;
  try {
    handle = await python;
  } catch (error) {
    self.postMessage({ failure: String(error) });
    return;
  }
  try {
    self.postMessage({ id, response: JSON.parse(handle(method, path, body)) });
  } catch (error) {
    console.error(error);
    self.postMessage({ id, response: { status: 500, body: null } });
  }
};
