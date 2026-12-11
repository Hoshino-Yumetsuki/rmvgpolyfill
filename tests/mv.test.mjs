import assert from 'node:assert/strict';
import test from 'node:test';
import { bootPage } from './browser.mjs';

function loadManagers(globals) {
    const listeners = new Map();
    bootPage({
        Utils: { RPGMAKER_NAME: 'MV' },
        document: {
            readyState: 'loading', currentScript: { dataset: { audio: 'ogg' } },
            addEventListener: (name, fn) => listeners.set(name, fn),
            removeEventListener: name => listeners.delete(name),
        },
        ...globals,
    });
    listeners.get('load')({ target: { localName: 'script', src: 'https://game.example/js/rpg_managers.js' } });
    return listeners.get('DOMContentLoaded');
}

test('MV can filter preload plugins and select Ogg without a script loader', () => {
    const PluginManager = { setup(plugins) { return plugins.filter(plugin => plugin.status); } };
    const AudioManager = { audioFileExt: () => '.m4a' };
    const ready = loadManagers({ PluginManager, AudioManager, WebAudio: { canPlayOgg: () => true } });
    const other = { name: 'Other', status: true };
    assert.deepEqual(PluginManager.setup([{ name: 'BY_Preload', status: true }, other]), [other]);
    assert.equal(AudioManager.audioFileExt(), '.ogg');
    ready();
});

test('MV queues scripts without inventing a missing setup method or requiring audio support', () => {
    const calls = [];
    function loadScript(name) { assert.equal(this, PluginManager); calls.push(name); }
    const PluginManager = { loadScript };
    const ready = loadManagers({ PluginManager });
    assert.equal(PluginManager.setup, undefined);
    PluginManager.loadScript('one.js');
    PluginManager.loadScript('two.js');
    assert.deepEqual(calls, []);
    ready();
    assert.deepEqual(calls, ['one.js', 'two.js']);
    assert.equal(PluginManager.loadScript, loadScript);
});
