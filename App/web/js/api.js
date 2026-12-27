// Each project has a dedicated desktop process and a private stdin/stdout pipe.
let serial = 0
const pending = new Map()
chrome.webview.addEventListener("message", ({data}) => {
  const entry = pending.get(data.seq)
  if (!entry) return
  pending.delete(data.seq)
  if (data.status >= 400) entry.reject(new Error(data.data.error))
  else entry.resolve(data.data)
})
function request(url, options = {}) {
  return new Promise((resolve,reject) => {
    const seq = ++serial
    pending.set(seq,{resolve,reject})
    chrome.webview.postMessage(JSON.stringify({seq,url,method:options.method||"GET",
      body:options.body ? JSON.parse(options.body) : {}}))
  })
}

export const api = {
  boot() {
    return request('/api/boot');
  },
  getConfig() {
    return request('/api/config');
  },
  getClipboard() {
    return request('/api/clipboard');
  },
  getTree() {
    return request('/api/tree');
  },
  getFile(path, withReview = false) {
    return request(`/api/file?path=${encodeURIComponent(path)}${withReview ? '&withReview=1' : ''}`);
  },
  watchFile(path) {
    return request(`/api/file/watch?path=${encodeURIComponent(path)}`);
  },
  work(payload){return request('/api/work',{method:'POST',body:JSON.stringify(payload)})},
  saveFile(path, content, sha) {
    return request('/api/file', {
      method: 'PUT',
      body: JSON.stringify({ path, content, sha }),
    });
  },
  updatePrefs(body){return request('/api/prefs',{method:'POST',body:JSON.stringify(body)})},
  compileTex(payload) {
    return request('/api/compile', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  openPdfExternal(path) {
    return request('/api/open-pdf-external', {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  },
  listAux(path, scope = 'stem') {
    return request(
      `/api/aux?path=${encodeURIComponent(path)}&scope=${encodeURIComponent(scope)}`
    );
  },
  cleanAux(path, scope, files) {
    return request('/api/aux/clean', {
      method: 'POST',
      body: JSON.stringify({ path, scope, expected: files.map(({name, size}) => [name, size]) }),
    });
  },
};
