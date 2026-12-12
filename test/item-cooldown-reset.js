'use strict';
// Real installed Dispatcher/codec, in-memory client UI and scoped module hooks.
// No sockets, item use, game files, personal settings or runtime processes.
const assert = require('assert'), fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), toolbox = path.resolve(root, '../..');
global.TeraProxy = { DevMode: false };
const Dispatch = require(path.join(toolbox, 'node_modules/tera-network-proxy/lib/connection/dispatch'));
const data = require(path.join(toolbox, 'data/data.json'));
const createScope = require('../lib/scope'), createFps = require('../lib/fps');
const Cooldowns = require('../../Battle-notify-update/lib/cooldown');
const fpsDefaults = require('../lib/data/fps-defaults.json');
const beerIds = require('../../Auto-buff/config.json').beer.itemIds;
let failures = 0, checks = 0;
function fixture(enabled = true) {
    const client = [], trace = [], observed = [];
    const d = new Dispatch({ metadata: { protocolVersion: 376012, majorPatchVersion: 100,
        minorPatchVersion: 2, platform: 'pc', dataFolder: path.join(toolbox, 'data'),
        maps: { protocol: data.maps['376012'], sysmsg: {} } }, sendServer() { throw Error('Unexpected server write'); },
        sendClient(bytes) { client.push(bytes); } });
    const owned = [];
    const mod = { majorPatchVersion: 100, dispatch: d, settings: JSON.parse(JSON.stringify(fpsDefaults)),
        command: { add() {}, remove() {}, exec() { throw Error('Unexpected command'); }, message() {} },
        hook(name, version, ...args) {
            // The whole installed FPS factory registers normally. This scenario
            // delivers only item cooldowns, so other packet callbacks stay idle.
            if (name !== 'S_START_COOLTIME_ITEM') return { unrelated: true };
            const callback = args.pop();
            const hook = d.hook('game-utils-fps', name, version, ...args, event => {
                const result = callback(event); trace.push({ item: event.item, cooldown: event.cooldown, result }); return result;
            }); owned.push(hook); return hook;
        }, unhook(hook) { if (!hook.unrelated) d.unhook(hook); },
        setTimeout() { throw Error('Unexpected timer'); }, clearTimeout() {},
        saveSettings() { throw Error('Unexpected settings write'); }, error(text) { throw Error(text); } };
    const scope = createScope(mod, { settings: () => mod.settings, active: () => enabled,
        persist() { throw Error('Unexpected config save'); } });
    createFps(scope.api);
    const battle = new Cooldowns({ majorPatchVersion: 100, hook(name, version, ...args) {
        return d.hook('battle-notify', name, version, ...args);
    }, error: text => { throw Error(text); } });
    const r = d.protocol.resolveIdentifier('S_START_COOLTIME_ITEM', 1);
    function incoming(item, cooldown) {
        const bytes = d.protocol.write(r, { item, cooldown });
        const output = d.handle(bytes, true, false);
        if (output !== false) { observed.push(d.protocol.parse(r, output)); client.push(output); }
        return { bytes, output };
    }
    return { d, client, trace, observed, battle, incoming, stopFps: () => scope.close(),
        close() { scope.close(); battle.destructor(); d.unhookModule('battle-notify'); d.unhookModule('fixture-guard'); } };
}
function check(name, run) { checks++; try { run(); console.log('PASS ' + name); } catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.stack); } }
for (const item of beerIds) check('native combat reset reaches bar and tracker for beer ' + item, () => {
    const f = fixture(); f.incoming(item, 60);
    assert.strictEqual(f.observed[0].cooldown, 60);
    const reset = f.incoming(item, 0);
    assert.notStrictEqual(reset.output, false, 'Game Utils FPS must forward the authoritative item reset');
    assert(reset.output.equals(reset.bytes), 'Reset fields/bytes must remain unchanged');
    assert.strictEqual(f.observed[1].cooldown, 0, 'Client bar must receive zero remaining seconds');
    assert(f.battle.item(item).expires <= Date.now(), 'Notification tracker and client bar agree');
    assert(!f.trace.some(event => event.result === false), 'FPS handler cannot silence reset'); f.close();
});
check('positive cooldown seconds and unrelated item resets remain unchanged', () => {
    const f = fixture(); for (const cooldown of [120, 1, 0]) { const p = f.incoming(12345, cooldown);
        assert(p.output !== false && p.output.equals(p.bytes)); }
    assert.deepStrictEqual(f.observed.map(event => event.cooldown), [120, 1, 0]); f.close();
});
check('disabled FPS scope keeps native reset visible', () => { const f = fixture(false); assert.notStrictEqual(f.incoming(beerIds[0], 0).output, false); f.close(); });
check('existing intentional silencing is preserved and owned unload retains foreign hooks', () => {
    const f = fixture(); const guard = f.d.hook('fixture-guard', 'S_START_COOLTIME_ITEM', 1, { order: -1 }, event => event.item === 12345 ? false : undefined);
    assert.strictEqual(f.incoming(12345, 0).output, false);
    f.stopFps();
    assert.strictEqual(f.incoming(12345, 0).output, false, 'FPS unload must retain another owner\'s hook');
    assert.notStrictEqual(f.incoming(beerIds[0], 0).output, false);
    f.close(); assert(!f.d.hooks.size, 'Test-owned hooks all cleaned');
});
console.log(JSON.stringify({ runtime: process.versions.node, protocol: 376012, checks, failures, realGameInput: 0 }));
process.exitCode = failures ? 1 : 0;
