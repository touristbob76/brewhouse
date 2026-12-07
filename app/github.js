/* Tiny GitHub Contents API client. Files are read and written in the configured private repo.
   The token (fine-grained personal access token) is kept only in this browser's localStorage. */
(function (root) {
  const API = 'https://api.github.com';
  const cfg = () => JSON.parse(localStorage.getItem('bh_github') || '{}');
  const b64encBig = s => { const bytes = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); };
  const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, '')), c => c.charCodeAt(0)));
  const shas = {};     // path -> last known blob sha (needed to update a file)

  async function call(path, opts = {}) {
    const c = cfg(); if (!c.repo || !c.token) throw new Error('Connect GitHub in Settings first');
    const r = await fetch(`${API}/repos/${c.repo}${path}`, Object.assign({}, opts, {
      headers: Object.assign({ Authorization: 'Bearer ' + c.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, opts.headers || {}),
    }));
    if (r.status === 404) return null;
    if (!r.ok) { let m = r.statusText; try { m = (await r.json()).message || m; } catch (e) {} throw new Error(`GitHub ${r.status}: ${m}`); }
    return r.status === 204 ? {} : r.json();
  }
  const ref = () => '?ref=' + encodeURIComponent(cfg().branch || 'main');

  async function readJSON(path, fallback = null) {
    const j = await call(`/contents/${path}${ref()}`, { cache: 'no-store' });
    if (!j) return fallback;
    shas[path] = j.sha;
    const text = j.content ? b64dec(j.content) : await (await fetch(j.download_url)).text();
    cacheSet(path, text);
    return JSON.parse(text);
  }
  async function writeJSON(path, data, message) {
    const text = JSON.stringify(data, null, 1) + '\n';
    if (!(path in shas)) { const j = await call(`/contents/${path}${ref()}`); if (j) shas[path] = j.sha; }
    const body = { message: message || `Update ${path}`, content: b64encBig(text), branch: cfg().branch || 'main' };
    if (shas[path]) body.sha = shas[path];
    let j;
    try { j = await call(`/contents/${path}`, { method: 'PUT', body: JSON.stringify(body) }); }
    catch (e) {
      if (!/409|422/.test(e.message)) throw e;        // someone else changed the file: refetch sha once and retry
      const cur = await call(`/contents/${path}${ref()}`); body.sha = cur && cur.sha;
      j = await call(`/contents/${path}`, { method: 'PUT', body: JSON.stringify(body) });
    }
    shas[path] = j.content.sha; cacheSet(path, text);
    return j;
  }
  async function remove(path, message) {
    if (!(path in shas)) { const j = await call(`/contents/${path}${ref()}`); if (!j) return; shas[path] = j.sha; }
    await call(`/contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message: message || `Delete ${path}`, sha: shas[path], branch: cfg().branch || 'main' }) });
    delete shas[path]; localStorage.removeItem('bh_cache:' + path);
  }
  async function list(dir) {
    const j = await call(`/contents/${dir}${ref()}`, { cache: 'no-store' });
    if (!Array.isArray(j)) return [];
    j.forEach(f => shas[f.path] = f.sha);
    return j.filter(f => f.type === 'file');
  }
  async function dispatch(workflow, inputs) {
    return call(`/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: cfg().branch || 'main', inputs: inputs || {} }) });
  }
  async function runs(workflow) { return call(`/actions/workflows/${workflow}/runs?per_page=1`, { cache: 'no-store' }); }
  async function whoami() { const c = cfg(); const r = await call(''); if (!r) throw new Error(`Repo ${c.repo} not found or token can't see it`); return r; }

  function cacheSet(path, text) { try { localStorage.setItem('bh_cache:' + path, text); } catch (e) {} }
  function cacheGet(path, fallback) { const t = localStorage.getItem('bh_cache:' + path); return t ? JSON.parse(t) : fallback; }

  root.GH = { cfg, setCfg: c => localStorage.setItem('bh_github', JSON.stringify(c)), readJSON, writeJSON, remove, list, dispatch, runs, whoami, cacheGet };
})(window);
