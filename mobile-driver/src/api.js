import { UploadType } from 'expo-file-system';
import { API_URL } from './config';

let token = null;
let onUnauthorized = () => {};
export const setToken = (t) => {
  token = t;
};
export const authHeader = () => (token ? { Authorization: `Bearer ${token}` } : {});
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};

async function request(method, path, body, { raw, type, timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      method,
      signal: ctrl.signal,
      headers: { 'Content-Type': type || 'application/json', ...authHeader() },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new Error('No internet connection. Check your network and try again.');
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) throw new Error(data?.error || `Something went wrong (${res.status})`);
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),
  put: (path, body = {}) => request('PUT', path, body),
  del: (path) => request('DELETE', path),
  // Sends a file from the phone (an expo-file-system File) as the raw request body, as the document upload
  // routes expect. fetch() cannot send raw bytes reliably in Expo, so the native uploader does it.
  uploadFile: async (path, file, type) => {
    let res;
    try {
      res = await file.upload(`${API_URL}/api${path}`, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        mimeType: type,
        headers: { 'Content-Type': type, ...authHeader() },
      });
    } catch {
      throw new Error('No internet connection. Check your network and try again.');
    }
    const data = (() => {
      try {
        return JSON.parse(res.body);
      } catch {
        return null;
      }
    })();
    if (res.status === 401 && token) onUnauthorized();
    if (res.status < 200 || res.status >= 300) throw new Error(data?.error || `Something went wrong (${res.status})`);
    return data;
  },
};
