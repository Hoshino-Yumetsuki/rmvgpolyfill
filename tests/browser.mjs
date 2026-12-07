import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const script = readFileSync(new URL('../rmvgpolyfill.js', import.meta.url), 'utf8');

export function bootPage(globals = {}, dataset = {}, href = 'https://game.example/index.html') {
    const store = new Map();
    const location = new URL(href);
    const context = createContext({
        URL, TextDecoder, TextEncoder, AbortController, atob, btoa, location,
        localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
        document: { currentScript: { dataset }, readyState: 'loading', addEventListener() {}, removeEventListener() {} },
        ...globals,
    });
    context.window ??= context;
    runInContext(script, context, { filename: 'rmvgpolyfill.js' });
    return context;
}
