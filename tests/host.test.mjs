import assert from 'node:assert/strict';
import { bootPage } from './browser.mjs';
import { test } from 'node:test';
import { runInContext } from 'node:vm';

function launch(files = {}, globals = {}) {
    const base = 'https://game.example/releases/mv/';
    class XMLHttpRequest {
        open(method, url) { this.method = method; this.responseURL = String(url); }
        getResponseHeader() { return null; }
        overrideMimeType() {}
        send() {
            const name = decodeURIComponent(this.responseURL.slice(base.length));
            this.status = Object.hasOwn(files, name) ? 200 : 404;
            this.responseText = this.method === 'GET' ? Buffer.from(files[name] ?? '').toString('latin1') : '';
        }
    }
    return bootPage({ XMLHttpRequest, ...globals }, {}, base + 'index.html');
}

test('desktop detection and NW window methods do not switch classic UMD plugins to CommonJS', () => {
    let focusCount = 0, closeCount = 0;
    const warnings = [];
    const context = launch({}, {
        window: { focus: () => { focusCount++; }, close: () => { closeCount++; }, closed: false },
        console: { warn: message => warnings.push(message) },
    });
    const pluginDirectory = runInContext(`
        (function (plugin) {
            if (typeof exports === 'object' && typeof module !== 'undefined') module.exports = plugin;
            else window.plugin = plugin;
        })(function () {
            if (typeof require !== 'function' || typeof process !== 'object') throw new Error('not desktop');
            const gui = require('nw.gui');
            gui.Window.get().focus();
            if (process.platform === 'darwin') new gui.Menu({type: 'menubar'});
            nw.Window.get(window).showDevTools();
            nw.App.quit();
            return require('path').dirname(process.mainModule.filename);
        });
        window.plugin();
    `, context);
    assert.equal(pluginDirectory, '/game');
    assert.equal(context.process.cwd(), '/game');
    assert.equal(focusCount, 1);
    assert.equal(closeCount, 1);
    assert.match(warnings[0], /browser.*Developer Tools/);
    assert.match(warnings[1], /close it from the browser UI/);
    assert.throws(() => context.nw.Window.get().resizeTo(800, 600), { code: 'ERR_RMGVM_UNSUPPORTED' });
});

test('classic plugins skip their command-line entry point on an HTML game page', () => {
    const context = launch({ 'entry.js': 'module.exports = require.main.filename;' });
    const result = runInContext(`
        if (typeof require.main !== 'undefined' && require.main === module) require('commander');
        require('./entry') === process.mainModule.filename;
    `, context);
    assert.equal(result, true);
});

test('the MZ startup hook can register without closing the window, then quit without re-emitting close', () => {
    let closes = 0;
    const context = launch({}, { window: { close() { closes++; }, closed: true } });
    runInContext(`nw.Window.get().on("close", () => nw.App.quit());`, context);
    assert.equal(closes, 0);
    context.require('nw.gui').Window.get().close();
    assert.equal(closes, 1);
});

test('NW close listeners can defer closing, force it, or let the next close proceed', () => {
    let closes = 0;
    const win = launch({}, { window: { close() { closes++; }, closed: true } }).nw.Window.get();
    let calls = 0;
    function defer() { assert.equal(this, win); calls++; }
    assert.equal(win.on('close', defer), win);
    win.close();
    assert.equal(calls, 1);
    assert.equal(closes, 0);
    win.close(true);
    assert.equal(calls, 1);
    assert.equal(closes, 1);
    win.removeListener('close', defer).once('close', function () { this.close(true); });
    win.close();
    win.close();
    assert.equal(closes, 3);
});

test('NW focus and blur listeners follow the browser window until removed', () => {
    const window = new EventTarget();
    const win = launch({}, { window }).nw.Window.get();
    const seen = [];
    win.on('focus', function () { assert.equal(this, win); seen.push('focus'); })
        .once('blur', () => seen.push('blur'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('blur'));
    win.removeAllListeners();
    window.dispatchEvent(new Event('focus'));
    assert.deepEqual(seen, ['focus', 'blur']);
});

test('CommonJS resolves bundled package entries, nested dependencies and cycles against the requiring file', () => {
    const context = launch({
        'launch/local.js': 'module.exports = require("@tools/paint");',
        'node_modules/@tools/paint/package.json': '{"main":"lib/entry"}',
        'node_modules/@tools/paint/lib/entry/index.cjs': `#!ignored
            exports.phase = 'loading';
            const counterpart = require('./counterpart');
            module.exports = function () {
                return [counterpart.saw, require('palette').color, __dirname, __filename].join(':');
            };
        `,
        'node_modules/@tools/paint/lib/entry/counterpart.js': `exports.saw = require('./index.cjs').phase;`,
        'node_modules/@tools/paint/node_modules/palette/index.json': '\uFEFF{"color":"blue"}',
        'node_modules/palette/index.json': '{"color":"red"}',
    });
    const paint = context.require('./launch/local');
    assert.equal(paint(), 'loading:blue:/game/node_modules/@tools/paint/lib/entry:/game/node_modules/@tools/paint/lib/entry/index.cjs');
    assert.equal(context.require('/game/launch/local.js'), paint);
    assert.throws(() => context.require('@TOOLS/PAINT'), { code: 'MODULE_NOT_FOUND' });
    assert.equal(context.require.resolve('@tools/paint'), '/game/node_modules/@tools/paint/lib/entry/index.cjs');
});

test('CommonJS does not load native modules or paths outside the game, and failed evaluation can be retried', () => {
    const context = launch({
        'node_modules/native/index.node': 'must not be evaluated',
        'launch/retry.js': 'if (!globalThis.attempted) { globalThis.attempted = true; throw new Error("retry"); } module.exports = 42;',
    });
    assert.throws(() => context.require('native'), { code: 'ERR_RMGVM_UNSUPPORTED' });
    assert.throws(() => context.require('node:child_process'), { code: 'ERR_RMGVM_UNSUPPORTED' });
    assert.throws(() => context.require('unknown'), { code: 'MODULE_NOT_FOUND' });
    assert.throws(() => context.require('../../launch/retry.js'), { code: 'MODULE_NOT_FOUND' });
    assert.throws(() => context.require('./launch/retry'), /retry/);
    assert.equal(context.require('./launch/retry'), 42);
});

test('missing text codecs do not prevent host or binary file operations from loading', () => {
    const context = launch({ 'asset.bin': 'ok' }, { TextEncoder: undefined, TextDecoder: undefined });
    assert.equal(context.require('path').resolve('save'), '/game/save');
    const fs = context.require('fs');
    assert.deepEqual(Array.from(fs.readFileSync('asset.bin')), [111, 107]);
    fs.writeFileSync('save.txt', '存档');
    assert.equal(fs.readFileSync('save.txt', 'utf8'), '存档');
    assert.throws(() => fs.readFileSync('save.txt'), { code: 'ENOTSUP' });
    assert.throws(() => fs.readFileSync('asset.bin', 'utf8'), { code: 'ENOTSUP' });
});

test('host shims load without script metadata or MV event hooks', () => {
    const context = launch({}, { document: { readyState: 'loading', currentScript: null } });
    assert.equal(context.RMGVM.id, '/releases/mv/');
    assert.equal(context.require('path').resolve('save'), '/game/save');
});

test('a native NW.js game keeps its own module loader when the tag is present', () => {
    const process = { versions: { nw: '0.99.0' } };
    const context = bootPage({ process, require: name => `native:${name}` }, {}, 'file:///game/index.html');
    assert.equal(context.require('fs'), 'native:fs');
    assert.equal(context.process, process);
});

test('http.get streams split UTF-8 and completes responses without a body', { timeout: 1000 }, async () => {
    const requests = [];
    const context = launch({}, {
        fetch: async url => {
            requests.push(url.href);
            if (url.pathname.endsWith('/empty')) return new Response(null, { status: 204 });
            return new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(Uint8Array.of(0xe5, 0x85));
                    controller.enqueue(Uint8Array.of(0x89, 0x21));
                    controller.close();
                },
            }));
        },
    });
    const { get } = context.require('http');
    const collect = input => new Promise((resolve, reject) => {
        get(input, response => {
            let body = '';
            response.setEncoding('utf8')
                .on('data', chunk => { body += chunk; })
                .once('end', () => resolve([response.statusCode, body]));
        }).once('error', reject);
    });
    assert.deepEqual(await collect('fixture'), [200, '光!']);
    assert.deepEqual(await collect({ protocol: 'https:', hostname: 'game.example', path: '/empty' }), [204, '']);
    assert.deepEqual(requests, ['https://game.example/releases/mv/fixture', 'https://game.example/empty']);
});

test('http.get reports fetch failures and aborts through the browser signal', { timeout: 1000 }, async () => {
    const failure = new TypeError('Failed to fetch');
    let requestSignal;
    const context = launch({}, {
        fetch: async (url, { signal }) => {
            if (url.pathname.endsWith('/fail')) throw failure;
            requestSignal = signal;
            return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        },
    });
    const { get } = context.require('http');
    const observed = await new Promise(resolve => get('/fail').once('error', resolve));
    assert.equal(observed, failure);
    const pending = get('/slow', () => assert.fail('aborted request delivered a response'));
    assert.equal(requestSignal.aborted, false);
    pending.destroy();
    assert.equal(requestSignal.aborted, true);
});
