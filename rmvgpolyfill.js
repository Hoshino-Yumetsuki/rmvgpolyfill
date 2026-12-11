// Before game scripts: <script src="rmvgpolyfill.js"></script> (classic, no async/defer).
// Game paths are relative to the page, not this script. Serve the game over HTTP(S).
// data-id pins the save namespace; data-audio="ogg" opts MV into supported Ogg playback.
(() => {
    'use strict';
    const versions = globalThis.process?.versions;
    if (versions?.nw || versions?.['node-webkit'] || globalThis.RMGVM?.fs) return;
    const page = new URL(location.href);
    if (page.protocol !== 'http:' && page.protocol !== 'https:') {
        throw new Error('RMGVM: serve the game directory over HTTP(S), not file://');
    }
    const base = new URL('.', page);
    const { id, audio } = document.currentScript?.dataset ?? {};
    const vm = globalThis.RMGVM = {
        base: base.href,
        entry: decodeURIComponent(page.pathname.slice(base.pathname.length)) || 'index.html',
        id: id || base.pathname,
        audio,
    };
    installFiles(vm);
    installHost(vm);
    installMV(vm);

    function installHost(vm) {
        const { fs, path, entry, base, resolveAsset } = vm;
        const root = '/game';
        const mainModule = { filename: `${root}/${entry}` };

        function unsupported(api, detail = 'is not available in a browser tab') {
            const error = new Error(`RMGVM: ${api} ${detail}`);
            error.code = 'ERR_RMGVM_UNSUPPORTED';
            return error;
        }

        function closeWindow() {
            window.close();
            if (!window.closed) {
                console.warn('RMGVM: If the browser does not close this game tab, close it from the browser UI.');
            }
        }

        function devToolsInstruction() {
            console.warn('RMGVM cannot inspect or control Developer Tools. Use your browser’s Developer Tools menu or shortcut.');
        }

        const windowEvents = events('nw.Window', ['close', 'focus', 'blur'], {
            focus: () => window.focus(),
            // A browser unload can also mean reload or navigation. Only NW close requests are interceptable.
            close(force) {
                if (force === true || !windowEvents.emit('close')) closeWindow();
            },
            reload: () => window.location.reload(),
            get isFullscreen() { return Boolean(document.fullscreenElement); },
            enterFullscreen() {
                const element = document.documentElement;
                if (!element.requestFullscreen) throw unsupported('nw.Window.enterFullscreen');
                return element.requestFullscreen();
            },
            leaveFullscreen() {
                if (!document.exitFullscreen) throw unsupported('nw.Window.leaveFullscreen');
                return document.exitFullscreen();
            },
            toggleFullscreen() {
                return this.isFullscreen ? this.leaveFullscreen() : this.enterFullscreen();
            },
            moveTo() { throw unsupported('nw.Window.moveTo'); },
            moveBy() { throw unsupported('nw.Window.moveBy'); },
            resizeTo() { throw unsupported('nw.Window.resizeTo'); },
            resizeBy() { throw unsupported('nw.Window.resizeBy'); },
            isDevToolsOpen: devToolsInstruction,
            showDevTools: devToolsInstruction,
            closeDevTools: devToolsInstruction,
        });
        for (const name of ['focus', 'blur']) {
            window.addEventListener?.(name, () => windowEvents.emit(name));
        }
        const nw = {
            App: { argv: [], quit: closeWindow },
            Window: {
                get(target = window) {
                    if (target !== window) throw unsupported('nw.Window.get', 'supports only the game window');
                    return windowEvents.api;
                },
            },
            Menu: class { constructor() { throw unsupported('nw.Menu'); } },
            Clipboard: { get() { throw unsupported('nw.Clipboard'); } },
        };

        function events(api, supported, apiObject = {}, started) {
            const listeners = new Map();
            function add(name, listener, once) {
                if (!supported.includes(name)) throw unsupported(`${api} event '${name}'`);
                if (typeof listener !== 'function') throw new TypeError(`${api} event listener must be a function`);
                listeners.set(name, [...(listeners.get(name) ?? []), { listener, once }]);
                started?.(name);
                return apiObject;
            }
            function remove(name, item) {
                const active = listeners.get(name);
                if (active) listeners.set(name, active.filter(entry => entry !== item));
            }
            Object.assign(apiObject, {
                on: (name, listener) => add(name, listener, false),
                once: (name, listener) => add(name, listener, true),
                removeListener(name, listener) {
                    const item = listeners.get(name)?.slice().reverse().find(entry => entry.listener === listener);
                    if (item) remove(name, item);
                    return apiObject;
                },
                removeAllListeners(name) {
                    if (name === undefined) listeners.clear();
                    else listeners.delete(name);
                    return apiObject;
                },
            });
            return {
                api: apiObject,
                emit(name, ...args) {
                    const current = listeners.get(name);
                    if (!current?.length) return false;
                    for (const item of current) {
                        if (item.once) {
                            if (item.fired) continue;
                            item.fired = true;
                            remove(name, item);
                        }
                        item.listener.apply(apiObject, args);
                    }
                    return true;
                },
            };
        }

        function get(input, callback) {
            let url, headers;
            if (typeof input === 'string' || input instanceof URL) {
                url = new URL(input, base);
            } else {
                const { protocol = 'http:', hostname, host, port, path: requestPath = '/', headers: requestHeaders, ...options } = input;
                const unsupportedOptions = Object.keys(options);
                if (unsupportedOptions.length) throw unsupported('http.get options', `do not support ${unsupportedOptions.join(', ')}`);
                headers = requestHeaders;
                url = new URL(`${protocol}//${hostname ?? host ?? 'localhost'}`);
                if (port != null) url.port = port;
                if (!requestPath.startsWith('/')) throw new TypeError('http.get path must start with /');
                // Assign to the established origin, even if the path starts with two slashes.
                url = new URL(url.origin + requestPath);
            }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                throw unsupported('http.get', `cannot use the ${url.protocol} protocol`);
            }

            const controller = new AbortController();
            const request = events('http.get request', ['response', 'error', 'abort']);
            if (callback !== undefined) request.api.once('response', callback);
            request.api.abort = () => {
                if (controller.signal.aborted) return;
                controller.abort();
                request.emit('abort');
            };
            request.api.destroy = () => {
                request.api.abort();
                return request.api;
            };
            function reportError(error) {
                if (!controller.signal.aborted && !request.emit('error', error)) {
                    queueMicrotask(() => { throw error; });
                }
            }

            fetch(url, { headers, signal: controller.signal }).then(response => {
                if (controller.signal.aborted) return;
                let decoder, reading = false;
                const incoming = events('http.get response', ['data', 'end', 'error'], {}, name => {
                    if (name === 'data') resume();
                });
                async function pump() {
                    const reader = response.body?.getReader();
                    if (reader) {
                        try {
                            while (!controller.signal.aborted) {
                                const { done, value } = await reader.read();
                                if (done || controller.signal.aborted) break;
                                const chunk = decoder ? decoder.decode(value, { stream: true }) : value;
                                if (chunk.length) incoming.emit('data', chunk);
                            }
                        } finally {
                            reader.releaseLock();
                        }
                    }
                    if (controller.signal.aborted) return;
                    const tail = decoder?.decode();
                    if (tail) incoming.emit('data', tail);
                    incoming.emit('end');
                }
                function resume() {
                    if (!reading) {
                        reading = true;
                        Promise.resolve().then(pump).catch(error => {
                            if (!controller.signal.aborted && !incoming.emit('error', error)) reportError(error);
                        });
                    }
                    return incoming.api;
                }
                Object.assign(incoming.api, {
                    statusCode: response.status,
                    statusMessage: response.statusText,
                    headers: Object.fromEntries(response.headers),
                    setEncoding(encoding) {
                        decoder = new TextDecoder(encoding);
                        return incoming.api;
                    },
                    resume,
                });
                if (!request.emit('response', incoming.api)) resume();
            }, reportError);
            return request.api;
        }

        const builtins = new Map([
            ['fs', fs], ['path', path], ['http', { get }], ['nw', nw], ['nw.gui', nw],
        ]);
        const moduleCache = Object.create(null);
        const extensions = ['', '.js', '.json', '.cjs', '.node'];

        function catalogFile(filename) {
            const normalized = path.normalize(filename);
            if (!normalized.startsWith(`${root}/`)) return null;
            const relative = resolveAsset(normalized.slice(root.length + 1));
            return relative === null ? null : `${root}/${relative}`;
        }

        function asFile(filename) {
            if (/(?:\/|\/\.{1,2})$/.test(filename)) return null;
            for (const extension of extensions) {
                const file = catalogFile(filename + extension);
                if (file) return file;
            }
            return null;
        }

        function asIndex(dirname) {
            return asFile(`${dirname}/index`);
        }

        function asFileOrDirectory(filename) {
            const file = asFile(filename);
            if (file) return file;
            const manifest = catalogFile(`${filename}/package.json`);
            if (manifest) {
                const { main } = loadFile(manifest);
                if (typeof main === 'string' && main) {
                    const target = `${filename}/${main}`;
                    const resolved = asFile(target) ?? asIndex(target);
                    if (resolved) return resolved;
                }
            }
            return asIndex(filename);
        }

        function resolveModule(id, from) {
            if (typeof id !== 'string' || !id) throw new TypeError('require() expects a nonempty module specifier');
            const builtin = id.startsWith('node:') ? id.slice(5) : id;
            if (builtins.has(builtin)) return builtin;
            if (id.startsWith('node:')) throw unsupported(`Node module '${id}'`);
            const specifier = id.replaceAll('\\', '/');
            let dir = path.dirname(from);
            if (specifier.startsWith('/') || /^(?:\.{1,2})(?:\/|$)/.test(specifier)) {
                const file = asFileOrDirectory(specifier.startsWith('/') ? specifier : `${dir}/${specifier}`);
                if (file) return file;
            } else if (!/[:\0]|(?:^|\/)\.{1,2}(?:\/|$)/.test(specifier)) {
                for (;;) {
                    if (!dir.endsWith('/node_modules')) {
                        const file = asFileOrDirectory(`${dir}/node_modules/${specifier}`);
                        if (file) return file;
                    }
                    if (dir === root) break;
                    dir = path.dirname(dir);
                }
            }
            const error = new Error(`RMGVM: Cannot find module '${id}' from '${from}'; only browser shims and bundled CommonJS files are available`);
            error.code = 'MODULE_NOT_FOUND';
            throw error;
        }

        function makeRequire(from) {
            function require(id) {
                const file = resolveModule(id, from);
                return builtins.has(file) ? builtins.get(file) : loadFile(file);
            }
            require.resolve = id => resolveModule(id, from);
            require.cache = moduleCache;
            return require;
        }

        function loadFile(filename) {
            if (moduleCache[filename]) return moduleCache[filename].exports;
            const extension = path.extname(filename).toLowerCase();
            if (extension && extension !== '.js' && extension !== '.cjs' && extension !== '.json') {
                throw unsupported(`Module '${filename}'`, 'is not a CommonJS JavaScript or JSON file');
            }
            const module = { id: filename, filename, exports: {}, loaded: false, require: makeRequire(filename) };
            module.require.main = mainModule;
            moduleCache[filename] = module;
            try {
                const source = fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '');
                if (extension === '.json') {
                    module.exports = JSON.parse(source);
                } else {
                    // The game scripts still run as classic globals; only required modules get a CommonJS wrapper.
                    const execute = new Function('exports', 'require', 'module', '__filename', '__dirname',
                        `${source.replace(/^#![^\r\n]*/, '')}\n//# sourceURL=rmgvm:${encodeURI(filename)}`);
                    execute.call(module.exports, module.exports, module.require, module, filename, path.dirname(filename));
                }
                module.loaded = true;
                return module.exports;
            } catch (error) {
                delete moduleCache[filename];
                throw error;
            }
        }

        // Classic page scripts have no CommonJS module or command-line entry point.
        mainModule.require = makeRequire(mainModule.filename);
        globalThis.require = mainModule.require;
        globalThis.process = { mainModule, cwd: () => root, platform: 'win32', exit: closeWindow };
        globalThis.nw = nw;
    }

    function installMV(vm) {
        if (document.readyState !== 'loading' || typeof document.addEventListener !== 'function' ||
            typeof document.removeEventListener !== 'function') return;
        const { audio } = vm;
        let flushPlugins;

        function onScriptLoad({ target }) {
            if (target.localName !== 'script' ||
                !/^[^?#]*\/rpg_managers\.js(?:[?#]|$)/.test(target.src)) return;
            const { Utils, PluginManager, AudioManager, WebAudio } = globalThis;
            if (Utils?.RPGMAKER_NAME !== 'MV') return;
            document.removeEventListener('load', onScriptLoad, true);

            // The parser-blocking managers script has run, but main.js has not called setup yet.
            if (typeof PluginManager?.setup === 'function') {
                const setup = PluginManager.setup;
                PluginManager.setup = function (plugins) {
                    // BY_Preload replaces MV's boot scene to scan asset directories. Keep MV's normal boot.
                    for (const plugin of plugins) {
                        if (plugin.name === 'BY_Preload') plugin.status = false;
                    }
                    return setup.apply(this, arguments);
                };
            }
            if (typeof PluginManager?.loadScript === 'function') {
                const loadScript = PluginManager.loadScript;
                let queued = [];
                function enqueue() {
                    if (!queued) return loadScript.apply(this, arguments);
                    queued.push([this, arguments]);
                }
                PluginManager.loadScript = enqueue;
                flushPlugins = () => {
                    const pending = queued;
                    queued = null;
                    if (PluginManager.loadScript === enqueue) PluginManager.loadScript = loadScript;
                    // Native MV inserts ordered external scripts with async=false. The browser
                    // delays window.load until those scripts have executed or failed to load.
                    for (const [receiver, args] of pending) loadScript.apply(receiver, args);
                };
            }

            if (audio === 'ogg' && typeof AudioManager?.audioFileExt === 'function' &&
                typeof WebAudio?.canPlayOgg === 'function') {
                const audioFileExt = AudioManager.audioFileExt;
                AudioManager.audioFileExt = function () {
                    return WebAudio.canPlayOgg() ? '.ogg' : audioFileExt.apply(this, arguments);
                };
            }
        }

        document.addEventListener('load', onScriptLoad, true);
        document.addEventListener('DOMContentLoaded', () => {
            document.removeEventListener('load', onScriptLoad, true);
            flushPlugins?.();
        }, { once: true });
    }

    function installFiles(vm) {
        const root = '/game';
        const storageKey = `rmgvm:fs:${vm.id}`;
        let encoder, decoder;
        const base = new URL(vm.base);

        function slashes(value) {
            if (typeof value !== 'string') throw new TypeError('Path must be a string');
            return value.replace(/\\/g, '/');
        }

        function normalize(value) {
            const input = slashes(value);
            const absolute = input.startsWith('/');
            const parts = [];
            for (const part of input.split('/')) {
                if (!part || part === '.') continue;
                if (part !== '..') parts.push(part);
                else if (parts.length && parts.at(-1) !== '..') parts.pop();
                else if (!absolute) parts.push(part);
            }
            const body = parts.join('/');
            if (!body && absolute) return '/';
            return (absolute ? '/' : '') + (body || '.') + (input.endsWith('/') ? '/' : '');
        }

        function resolve(...values) {
            let result = '';
            for (let i = values.length - 1; i >= -1; i--) {
                const part = i < 0 ? root : slashes(values[i]);
                if (!part) continue;
                result = result ? `${part}/${result}` : part;
                if (part.startsWith('/')) break;
            }
            return normalize(result).replace(/\/$/, '') || '/';
        }

        function basename(value, suffix = '') {
            const input = slashes(value).replace(/\/+$/, '');
            const name = input.slice(input.lastIndexOf('/') + 1);
            return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
        }

        const path = {
            sep: '/',
            delimiter: ':',
            normalize,
            resolve,
            basename,
            join: (...values) => normalize(values.map(slashes).filter(Boolean).join('/')),
            dirname(value) {
                const raw = slashes(value);
                const input = raw.replace(/\/+$/, '');
                const index = input.lastIndexOf('/');
                if (index < 0) return raw.startsWith('/') ? '/' : '.';
                if (index === 0) return '/';
                return input.startsWith('//') && index === 1 ? '//' : input.slice(0, index);
            },
            extname(value) {
                const name = basename(value);
                const dot = name.lastIndexOf('.');
                return dot > 0 && name !== '..' ? name.slice(dot) : '';
            },
            isAbsolute: value => slashes(value).startsWith('/'),
        };
        path.posix = path;
        vm.path = path;

        const parentKey = key => key.slice(0, Math.max(0, key.lastIndexOf('/')));
        const isDir = entry => entry?.type === 'directory';
        const seed = new Map([['', { name: '', type: 'directory' }]]);
        const misses = new Set();
        const contents = new Map();

        function resourceURL(key) {
            const url = new URL(base);
            url.pathname += key.split('/').map(encodeURIComponent).join('/');
            return url;
        }

        function request(method, url, syscall, value, { binary = false, slashRedirect = false } = {}) {
            if (url.origin !== location.origin || url.origin !== base.origin ||
                !/^https?:$/.test(url.protocol) || !url.pathname.startsWith(base.pathname) ||
                /%2f|%5c/i.test(url.pathname.slice(base.pathname.length)) ||
                url.username || url.password || url.hash) throw error('EACCES', syscall, value);

            const xhr = new XMLHttpRequest();
            xhr.open(method, url.href, false);
            // Synchronous window XHR cannot use responseType = 'arraybuffer'.
            if (binary) xhr.overrideMimeType('text/plain; charset=x-user-defined');
            try {
                xhr.send();
            } catch (cause) {
                throw Object.assign(error('EIO', syscall, value), { cause });
            }
            // XHR follows redirects before exposing the final URL. Only a directory's slash redirect is expected.
            if (xhr.responseURL && xhr.responseURL !== url.href &&
                !(slashRedirect && xhr.responseURL === `${url.href}/`)) throw error('EACCES', syscall, value);
            return xhr;
        }

        const ok = xhr => xhr.status >= 200 && xhr.status < 300;
        const absent = xhr => xhr.status === 404 || xhr.status === 410;

        function remember(key, type) {
            const entry = type === 'directory' ? { name: key, type } : { name: key, type, source: key };
            seed.set(key, entry);
            for (let parent = parentKey(key); !seed.has(parent); parent = parentKey(parent)) {
                seed.set(parent, { name: parent, type: 'directory' });
            }
            return entry;
        }

        function packaged(key, syscall, value) {
            const known = seed.get(key);
            if (known) return known;
            if (misses.has(key)) return;

            const url = resourceURL(key);
            const xhr = request('HEAD', url, syscall, value, { slashRedirect: true });
            if (xhr.responseURL === `${url.href}/`) return remember(key, 'directory');
            if (absent(xhr)) {
                misses.add(key);
                return;
            }
            if (!ok(xhr)) throw error('EIO', syscall, value, `HTTP ${xhr.status}`);
            const entry = remember(key, 'file');
            entry.size = contentLength(xhr);
            return entry;
        }

        function contentLength(xhr) {
            const length = xhr.getResponseHeader('Content-Length');
            const size = Number(length);
            if (length && !xhr.getResponseHeader('Content-Encoding') && Number.isSafeInteger(size) && size >= 0) return size;
        }

        vm.resolveAsset = function (relative) {
            const input = slashes(relative);
            if (input.startsWith('/') || /[\0\uD800-\uDFFF]/u.test(input)) return null;
            const key = normalize(input);
            if (key === '.' || key === '..' || key.startsWith('../') || key.endsWith('/')) return null;
            return packaged(key, 'resolveAsset', relative)?.source ?? null;
        };

        function error(code, syscall, value, detail) {
            return Object.assign(new Error(`${code}: ${syscall} '${value}'${detail ? `: ${detail}` : ''}`), {
                code, syscall, path: value,
            });
        }

        function locate(value, syscall) {
            const input = slashes(value);
            if (!input || /[\0\uD800-\uDFFF]/u.test(input)) throw error('EINVAL', syscall, value);
            const absolute = resolve(input);
            if (absolute === root) return '';
            if (!absolute.startsWith(`${root}/`)) throw error('EACCES', syscall, value);
            return absolute.slice(root.length + 1);
        }

        let stored;
        let overlay;
        function readOverlay(refresh = false) {
            if (overlay && !refresh) return overlay;
            const raw = localStorage.getItem(storageKey);
            if (!overlay || raw !== stored) {
                overlay = new Map(JSON.parse(raw ?? '[]'));
                stored = raw;
            }
            return overlay;
        }

        globalThis.addEventListener?.('storage', event => {
            if (event.key === storageKey || event.key === null) overlay = undefined;
        });

        // One storage write makes rename atomic and leaves both paths intact on quota errors.
        function persist(next) {
            const serialized = JSON.stringify([...next]);
            localStorage.setItem(storageKey, serialized);
            stored = serialized;
            overlay = next;
        }

        function get(entries, key, syscall, value) {
            if (entries.has(key)) return entries.get(key);
            for (let parent = key; parent; ) {
                parent = parentKey(parent);
                if (entries.has(parent) || seed.get(parent)?.type === 'file') return null;
            }
            return packaged(key, syscall, value);
        }

        function children(entries, key, syscall, value) {
            if (!entries.has(key)) throw error('ENOTSUP', syscall, value, 'Cannot inspect the contents of a packaged directory');
            const result = new Map();
            for (const [child, entry] of entries) {
                if (entry && parentKey(child) === key) result.set(child, entry);
            }
            return result;
        }

        function shadowsSeed(entries, key) {
            if (!entries.has(key)) return seed.has(key);
            const entry = entries.get(key);
            return entry === null || entry.shadow;
        }

        function remove(entries, key) {
            if (shadowsSeed(entries, key)) entries.set(key, null);
            else entries.delete(key);
        }

        function requireEntry(entries, key, syscall, value) {
            const entry = get(entries, key, syscall, value);
            if (entry) return entry;
            for (let parent = parentKey(key); parent; parent = parentKey(parent)) {
                const ancestor = get(entries, parent, syscall, value);
                if (ancestor && !isDir(ancestor)) throw error('ENOTDIR', syscall, value);
            }
            throw error('ENOENT', syscall, value);
        }

        function requireDir(entries, key, syscall, value) {
            const entry = requireEntry(entries, key, syscall, value);
            if (!isDir(entry)) throw error('ENOTDIR', syscall, value);
            return entry;
        }

        function utf8(options) {
            const encoding = typeof options === 'string' ? options : options?.encoding;
            if (encoding == null) return false;
            if (typeof encoding === 'string' && /^utf-?8$/i.test(encoding)) return true;
            throw new TypeError(`Unsupported encoding: ${encoding}`);
        }

        function bytesFromString(binary) {
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i) & 0xff;
            return bytes;
        }

        function encodeBytes(data) {
            const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
            let binary = '';
            for (let i = 0; i < view.length; i += 8192) {
                binary += String.fromCharCode(...view.subarray(i, i + 8192));
            }
            return btoa(binary);
        }

        function readSeed(source, syscall, value) {
            if (!contents.has(source)) {
                const xhr = request('GET', resourceURL(source), syscall, value, { binary: true });
                if (!ok(xhr) && !absent(xhr)) throw error('EIO', syscall, value, `HTTP ${xhr.status}`);
                contents.set(source, absent(xhr) ? null : xhr.responseText);
            }
            const binary = contents.get(source);
            if (binary === null) throw error('ENOENT', syscall, value);
            return binary;
        }

        function readBytes(entry, syscall, value) {
            if (entry.text !== undefined) {
                if (typeof TextEncoder !== 'function') throw error('ENOTSUP', syscall, value, 'TextEncoder is unavailable');
                encoder ??= new TextEncoder();
                return encoder.encode(entry.text);
            }
            if (entry.base64 !== undefined) return bytesFromString(atob(entry.base64));
            return bytesFromString(readSeed(entry.source, syscall, value));
        }

        function fileSize(entry, value) {
            if (entry.source === undefined) return readBytes(entry, 'stat', value).length;
            if (contents.has(entry.source)) return readSeed(entry.source, 'stat', value).length;
            const metadata = seed.get(entry.source) ?? entry;
            if (!('size' in metadata)) {
                const xhr = request('HEAD', resourceURL(entry.source), 'stat', value);
                if (absent(xhr)) throw error('ENOENT', 'stat', value);
                if (!ok(xhr)) throw error('EIO', 'stat', value, `HTTP ${xhr.status}`);
                metadata.size = contentLength(xhr);
            }
            if (metadata.size !== undefined) return metadata.size;
            return readSeed(entry.source, 'stat', value).length;
        }

        function collectMove(entries, key, entry, name, moves, value) {
            moves.push([key, name, { ...entry, name }]);
            if (isDir(entry)) {
                for (const [child, item] of children(entries, key, 'rename', value)) {
                    collectMove(entries, child, item, `${name}/${basename(item.name)}`, moves, value);
                }
            }
        }

        vm.fs = {
            existsSync(value) {
                let key;
                try {
                    key = locate(value, 'exists');
                } catch {
                    return false;
                }
                return !!get(readOverlay(), key, 'exists', value);
            },
            statSync(value) {
                const key = locate(value, 'stat');
                const entry = requireEntry(readOverlay(), key, 'stat', value);
                return {
                    isDirectory: () => isDir(entry),
                    isFile: () => !isDir(entry),
                    get size() { return isDir(entry) ? 0 : fileSize(entry, value); },
                };
            },
            readFileSync(value, options) {
                const key = locate(value, 'read');
                const text = utf8(options);
                const entry = requireEntry(readOverlay(), key, 'read', value);
                if (isDir(entry)) throw error('EISDIR', 'read', value);
                if (text && entry.text !== undefined) return entry.text;
                const bytes = readBytes(entry, 'read', value);
                if (!text) return bytes;
                if (typeof TextDecoder !== 'function') throw error('ENOTSUP', 'read', value, 'TextDecoder is unavailable');
                decoder ??= new TextDecoder('utf-8', { ignoreBOM: true });
                return decoder.decode(bytes);
            },
            writeFileSync(value, data, options) {
                const key = locate(value, 'write');
                utf8(options);
                const entries = readOverlay(true);
                const previous = get(entries, key, 'write', value);
                if (isDir(previous)) throw error('EISDIR', 'write', value);
                requireDir(entries, parentKey(key), 'write', value);
                const entry = { name: key, type: 'file' };
                if (shadowsSeed(entries, key)) entry.shadow = true;
                if (typeof data === 'string') entry.text = data.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
                else if (ArrayBuffer.isView(data)) entry.base64 = encodeBytes(data);
                else throw new TypeError('Expected file contents to be a string or byte view');
                persist(new Map(entries).set(key, entry));
            },
            mkdirSync(value, options) {
                const key = locate(value, 'mkdir');
                const entries = readOverlay(true);
                const previous = get(entries, key, 'mkdir', value);
                const recursive = options?.recursive;
                if (previous) {
                    if (recursive && isDir(previous)) return;
                    throw error('EEXIST', 'mkdir', value);
                }
                const next = new Map(entries);
                const pending = [key];
                let parent = parentKey(key);
                if (recursive) {
                    while (!get(entries, parent, 'mkdir', value)) {
                        pending.push(parent);
                        parent = parentKey(parent);
                    }
                }
                requireDir(entries, parent, 'mkdir', value);
                let first;
                for (let i = pending.length - 1; i >= 0; i--) {
                    const dir = pending[i];
                    const entry = { name: dir, type: 'directory' };
                    if (shadowsSeed(entries, dir)) entry.shadow = true;
                    next.set(dir, entry);
                    first ??= `${root}/${dir}`;
                }
                persist(next);
                return recursive ? first : undefined;
            },
            unlinkSync(value) {
                const key = locate(value, 'unlink');
                const entries = readOverlay(true);
                const entry = requireEntry(entries, key, 'unlink', value);
                if (isDir(entry)) throw error('EISDIR', 'unlink', value);
                const next = new Map(entries);
                remove(next, key);
                persist(next);
            },
            rmdirSync(value) {
                const key = locate(value, 'rmdir');
                if (!key) throw error('EBUSY', 'rmdir', value);
                const entries = readOverlay(true);
                requireDir(entries, key, 'rmdir', value);
                if (children(entries, key, 'rmdir', value).size) throw error('ENOTEMPTY', 'rmdir', value);
                const next = new Map(entries);
                remove(next, key);
                persist(next);
            },
            renameSync(from, to) {
                const source = locate(from, 'rename');
                const target = locate(to, 'rename');
                if (!source || !target) throw error('EBUSY', 'rename', from);
                const entries = readOverlay(true);
                const entry = requireEntry(entries, source, 'rename', from);
                if (source === target) return;
                const destination = get(entries, target, 'rename', to);
                if (destination) {
                    if (isDir(destination) !== isDir(entry)) {
                        throw error(isDir(destination) ? 'EISDIR' : 'ENOTDIR', 'rename', to);
                    }
                    if (isDir(destination) && children(entries, target, 'rename', to).size) {
                        throw error('ENOTEMPTY', 'rename', to);
                    }
                }
                if (isDir(entry) && target.startsWith(`${source}/`)) {
                    throw error('EINVAL', 'rename', to);
                }
                requireDir(entries, parentKey(target), 'rename', to);
                const moves = [];
                collectMove(entries, source, entry, target, moves, from);
                const next = new Map(entries);
                for (const [oldKey, newKey, item] of moves) {
                    remove(next, oldKey);
                    if (shadowsSeed(entries, newKey)) item.shadow = true;
                    else delete item.shadow;
                    next.set(newKey, item);
                }
                persist(next);
            },
        };
    }
})();
