export function getEnv(name, fallback = '') {
  if (typeof globalThis.Netlify !== 'undefined' && globalThis.Netlify?.env?.get) {
    const val = globalThis.Netlify.env.get(name);
    if (val !== undefined && val !== '') return val;
  }
  return process.env[name] || fallback;
}
