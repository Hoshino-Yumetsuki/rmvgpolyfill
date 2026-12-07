import assert from 'node:assert/strict';
import test from 'node:test';
import { bootPage } from './browser.mjs';

const base = 'https://game.example/releases/demo/';
const checkpoint = '测试点/Café #%.rpgsave';
const png = 'img/Faces/Sample.png';
const save = 'save/File1.rpgsave';
const bundled = new Map([
    [save, Buffer.from('MV save')],
    [checkpoint, Buffer.from('旧存档\uFEFF🌿')],
    [png, Buffer.from([0x00, 0x89, 0xff, 0x0a])],
]);

function fixture() {
    const files = new Map();
    const requests = [];
    const redirects = new Map();
    const directories = new Set(['save/', 'img/Faces/', '测试点/']);
    const storage = {
        full: false,
        getItem: key => files.get(key) ?? null,
        setItem(key, contents) {
            if (this.full) throw new DOMException('Save storage is full', 'QuotaExceededError');
            files.set(key, contents);
        },
    };
    class XMLHttpRequest {
        open(method, url, async) {
            assert.equal(async, false);
            this.method = method;
            this.url = url;
        }
        overrideMimeType(value) {
            this.binary = value.includes('charset=x-user-defined');
        }
        getResponseHeader(name) {
            return name === 'Content-Length' ? this.length : null;
        }
        send() {
            requests.push(`${this.method} ${this.url}`);
            assert.ok(this.url.startsWith(base));
            let relative = decodeURIComponent(this.url.slice(base.length));
            this.responseURL = redirects.get(relative) ?? this.url;
            if (this.method === 'HEAD' && directories.has(`${relative}/`)) {
                relative += '/';
                this.responseURL = `${this.url}/`;
            }
            const bytes = bundled.get(relative);
            this.status = bytes ? 200 : directories.has(relative) ? 403 : 404;
            this.length = bytes ? String(bytes.length) : null;
            this.responseText = !bytes || this.method === 'HEAD' ? '' : this.binary
                ? Array.from(bytes, byte => String.fromCharCode(byte < 128 ? byte : byte + 0xf700)).join('')
                : bytes.toString('utf8');
        }
    }
    function boot(dataset = {}, page = 'index.html') {
        return bootPage({ localStorage: storage, XMLHttpRequest }, dataset, base + page).RMGVM;
    }
    return { boot, requests, storage, redirects };
}

test('stat and module-style resolution probe exact filenames; reads fetch bytes once', () => {
    const { boot, requests } = fixture();
    const { fs, path, resolveAsset } = boot();
    assert.deepEqual(requests, []);
    const folder = path.join(path.dirname('\\game\\index.html'), 'save/');
    assert.equal(folder, '/game/save/');
    assert.equal(path.normalize('save\\.\\nest\\..\\'), 'save/');
    assert.equal(path.extname('测试点\\.checkpoint'), '');
    assert.equal(path.resolve('save', '..', 'img'), '/game/img');
    assert.equal(resolveAsset('img\\Faces\\.\\Sample.png'), png);
    assert.equal(fs.statSync(png).size, 4);
    assert.equal(fs.statSync(png).isFile(), true);
    assert.equal(fs.existsSync('img/Faces/sample.png'), false);
    assert.equal(resolveAsset('img/Faces/sample.png'), null);
    assert.deepEqual(requests, [
        `HEAD ${base}${png}`,
        `HEAD ${base}img/Faces/sample.png`,
    ]);
    const bytes = fs.readFileSync(png);
    assert.equal(bytes.constructor.name, 'Uint8Array');
    bytes[1] = 0;
    assert.deepEqual(Array.from(fs.readFileSync(png)), [0x00, 0x89, 0xff, 0x0a]);
    assert.equal(fs.readFileSync(folder + 'File1.rpgsave', { encoding: 'utf8' }), 'MV save');
    assert.equal(fs.readFileSync(checkpoint, 'utf-8'), '旧存档\uFEFF🌿');
    assert.equal(resolveAsset(checkpoint.normalize('NFD')), null);
    const encoded = '%E6%B5%8B%E8%AF%95%E7%82%B9/Caf%C3%A9%20%23%25.rpgsave';
    assert.deepEqual(requests.slice(2, 7), [
        `GET ${base}${png}`,
        `HEAD ${base}${save}`,
        `GET ${base}${save}`,
        `HEAD ${base}${encoded}`,
        `GET ${base}${encoded}`,
    ]);
    assert.equal(requests.length, 8);
});

test('a file and its inferred parents work without a listing, but destructive directory operations refuse partial data', () => {
    const { boot, requests } = fixture();
    const { fs } = boot();
    assert.equal(fs.statSync('save').isDirectory(), true);
    assert.equal(fs.readFileSync(save, 'utf8'), 'MV save');
    assert.equal(fs.readFileSync(png).length, 4);
    assert.equal(fs.statSync('img').isDirectory(), true);
    for (const action of [() => fs.rmdirSync('save'), () => fs.renameSync('save', 'backup')]) {
        assert.throws(action, { code: 'ENOTSUP' });
    }
    assert.ok(!requests.some(request => request.startsWith('GET ') && request.endsWith('/')));
    assert.equal(fs.readFileSync(save, 'utf8'), 'MV save');
    assert.equal(fs.statSync('save').isDirectory(), true);
});

test('overlay writes and seeded tombstones survive reload without touching other games', () => {
    const { boot, requests } = fixture();
    const { fs } = boot();
    fs.writeFileSync('save/New.rpgsave', '新存档');
    fs.writeFileSync('/game/save/File1.rpgsave', 'replacement', { encoding: 'utf8' });
    assert.equal(fs.readFileSync(save, 'utf8'), 'replacement');
    boot().fs.unlinkSync(save);
    assert.ok(requests.every(line => line.startsWith('HEAD ')));

    const reload = boot().fs;
    assert.equal(reload.readFileSync('save/New.rpgsave', 'utf8'), '新存档');
    assert.equal(reload.existsSync(save), false);
    assert.throws(() => reload.readFileSync(save), { code: 'ENOENT' });
    assert.equal(boot({}, 'alternate-entry.html').fs.readFileSync('save/New.rpgsave', 'utf8'), '新存档');
    assert.equal(boot({ id: 'other-game' }).fs.readFileSync(save, 'utf8'), 'MV save');
});

test('rename can replace a save atomically and retain a bundled source after reload', () => {
    const { boot, requests, storage } = fixture();
    const { fs } = boot();
    const to = 'save/File1.rpgsave.bak';
    fs.writeFileSync(to, 'old backup');
    storage.full = true;
    assert.throws(() => fs.renameSync(save, to), { name: 'QuotaExceededError' });
    assert.throws(() => fs.writeFileSync('save/new.rpgsave', 'not committed'), { name: 'QuotaExceededError' });
    assert.equal(fs.existsSync(save), true);
    assert.equal(boot().fs.existsSync('save/new.rpgsave'), false);
    assert.equal(boot().fs.readFileSync(to, 'utf8'), 'old backup');
    storage.full = false;
    fs.renameSync(save, to);
    assert.ok(requests.every(line => line.startsWith('HEAD ')));

    const reload = boot().fs;
    assert.equal(reload.existsSync(save), false);
    assert.equal(reload.readFileSync(to, 'utf8'), 'MV save');
    reload.unlinkSync(to);
    assert.equal(boot().fs.existsSync(to), false);
});

test('overlay directory mutations keep exact names and byte views across reloads', () => {
    const { boot } = fixture();
    const { fs } = boot();
    fs.mkdirSync('save/pending/events', { recursive: true });
    const payload = Uint8Array.of(0xff, 0x00, 0x87, 0x0a);
    fs.writeFileSync('save/pending/events/run.bin', payload.subarray(1, 3));
    assert.throws(() => fs.rmdirSync('save/pending'), { code: 'ENOTEMPTY' });
    fs.renameSync('save/pending', 'save/Complete');
    const reload = boot().fs;
    assert.equal(reload.existsSync('save/pending'), false);
    assert.equal(reload.existsSync('save/complete'), false);
    const file = 'save/Complete/events/run.bin';
    assert.deepEqual(Array.from(reload.readFileSync(file)), [0x00, 0x87]);
    assert.equal(reload.statSync(file).size, 2);
    reload.unlinkSync(file);
    reload.rmdirSync('save/Complete/events');
    reload.rmdirSync('save/Complete');
    assert.equal(boot().fs.existsSync('save/Complete'), false);
});

test('paths cannot escape the game or accept off-base redirects', () => {
    const { boot, requests, redirects } = fixture();
    const { fs, resolveAsset } = boot();
    assert.equal(fs.existsSync('/game/../outside'), false);
    assert.equal(fs.existsSync('/GAME'), false);
    assert.equal(resolveAsset('../img/Faces/Sample.png'), null);
    assert.throws(() => fs.writeFileSync('../outside', 'escape'), { code: 'EACCES' });
    assert.throws(() => fs.readFileSync('/game-sibling/save/File1.rpgsave'), { code: 'EACCES' });
    assert.deepEqual(requests, []);
    redirects.set(save, new URL('../File1.rpgsave', base).href);
    assert.throws(() => fs.readFileSync(save), { code: 'EACCES' });
    assert.deepEqual(requests, [`HEAD ${base}${save}`]);
});
