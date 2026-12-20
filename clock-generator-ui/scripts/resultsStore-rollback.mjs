// Exercise both revisions in one tab with real IndexedDB and session storage.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';

const candidate = fileURLToPath(new URL('..', import.meta.url));
assert.ok(process.argv.length === 3 && process.argv[2].trim(), 'Supply the prepared old UI directory');
const old = resolve(process.argv[2]);
assert.notEqual(old, resolve(candidate));

async function bundle(root) {
    const entry = resolve(root, 'rollback-entry.js');
    const output = await build({ root, configFile: false, publicDir: false,
        define: { APP_VERSION: JSON.stringify('rollback') },
        plugins: [{
            name: 'rollback-entry',
            resolveId(id) { if (id === entry) return '\0rollback-entry'; },
            load(id) {
                if (id !== '\0rollback-entry') return;
                const path = file => JSON.stringify(resolve(root, 'src/utils', file + '.ts'));
                return 'export * from ' + path('resultsStore') + '; import * as cache from ' + path('resultsCache')
                    + '; export { cache }; export { generatedForOf } from ' + path('resultsStaleness') + ';';
            },
        }],
        build: { write: false, commonjsOptions: { include: [/clock-generator/, /node_modules/], transformMixedEsModules: true },
            lib: { entry,
            name: 'storage', formats: ['iife'] } } });
    return [output].flat()[0].output.find(chunk => chunk.isEntry).code;
}

const before = await bundle(old);
const after = await bundle(candidate);
const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    await page.route('https://storage.test/**', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    async function load(code, mode = 'normal') {
        await page.goto('https://storage.test/');
        await page.addScriptTag({ content: code });
        return page.evaluate(async mode => {
            const proto = IDBDatabase.prototype;
            const { transaction, close } = proto;
            const trace = { modes: [], handler: false, closed: false };
            let owner;
            proto.close = function () {
                if (this === owner) trace.closed = true;
                return close.call(this);
            };
            proto.transaction = function (names, access = 'readonly', options) {
                if (!owner) {
                    owner = this;
                    trace.handler = typeof this.onversionchange === 'function';
                }
                trace.modes.push(access);
                if (mode === 'failed') throw new DOMException('startup unavailable', 'InvalidStateError');
                if (mode === 'closed' && access === 'readwrite') this.close();
                if (mode === 'race' && access === 'readwrite') {
                    // A newer ordinary write commits after discovery and before repair obtains the lock.
                    const replacement = transaction.call(this, ['entries', 'records'], 'readwrite');
                    const newer = replacement.objectStore('entries');
                    const records = replacement.objectStore('records');
                    const record = records.get('race');
                    record.onsuccess = () => {
                        record.result.results.alternatives[0].blueprintString = 'newer';
                        records.put(record.result);
                    };
                    const current = newer.get('race');
                    current.onsuccess = () => newer.put({ ...current.result, format: 'ordinary/1',
                        pick: { id: 'a', label: 'New' }, shownAt: 99 });
                }
                const tx = transaction.call(this, names, access, options);
                // Queue the event after the cursor starts. close() permits this transaction to finish.
                if ((mode === 'upgrade-scan' && access === 'readonly') || (mode === 'upgrade-repair' && access === 'readwrite')) {
                    queueMicrotask(() => this.dispatchEvent(new IDBVersionChangeEvent('versionchange')));
                }
                if (mode === 'unexpected-close' && access === 'readonly') {
                    queueMicrotask(() => {
                        this.close();
                        this.dispatchEvent(new Event('close'));
                    });
                }
                if (mode === 'read-abort' && access === 'readonly') queueMicrotask(() => tx.abort());
                if (mode === 'abort' && access === 'readwrite') queueMicrotask(() => tx.abort());
                return tx;
            };
            try {
                window.db = await storage.openResultsStore();
                return { ...trace, persistent: db.persistent };
            } finally {
                proto.transaction = transaction;
                proto.close = close;
            }
        }, mode);
    }
    assert.equal((await load(before)).persistent, true);
    await page.evaluate(async () => {
        const clock = { id: 'a', blueprintString: 'plain', transferHistory: null, stateTransitionHistory: null };
        await db.put({ generatedFor: { key: 'original', item: { name: 'iron-plate', quality: 'normal' },
            itemsPerSecond: 1, generatedAt: 1 }, stopped: false, alternatives: [clock] }, { id: 'a', label: 'A' }, 1);
        storage.writeShownMarker('original');
    });
    // Model a prior writer leaving a stale pick whose id also exists in ordinary results.
    await page.evaluate(async () => {
        const record = await db.get('original');
        for (const key of ['quarantine', 'invalid', 'kepler', 'experimental', 'config', 'format', 'race', 'foreign']) {
            await db.put({ ...record, generatedFor: { ...record.generatedFor, key } }, null, 1);
        }
        await new Promise((ok, fail) => {
            const open = indexedDB.open('clock-generator-results');
            open.onerror = () => fail(open.error);
            open.onsuccess = () => {
                const disk = open.result;
                const tx = disk.transaction(['entries', 'records'], 'readwrite');
                tx.onabort = () => fail(tx.error);
                tx.oncomplete = () => { disk.close(); ok(); };
                for (const table of ['entries', 'records']) {
                    const rows = tx.objectStore(table);
                    const get = rows.get('quarantine');
                    get.onsuccess = () => {
                        const row = { ...get.result, format: undefined };
                        if (table === 'entries') row.pick = { id: 'a', label: 'Expired', planner: 'experimental' };
                        rows.put(row);
                    };
                }
                const entries = tx.objectStore('entries');
                function change(rows, key, update) {
                    const read = rows.get(key);
                    read.onsuccess = () => rows.put(update(read.result));
                }
                for (const key of ['invalid', 'race']) change(entries, key, row => ({ ...row, format: 'unsupported' }));
                change(entries, 'experimental', row => ({ ...row, planner: 'experimental' }));
                change(entries, 'kepler', row => ({ ...row, pick: { id: 'kepler_chest_v1', label: 'Old' } }));
                const records = tx.objectStore('records');
                change(records, 'foreign', row => ({ ...row, results: { ...row.results, planner: 'experimental' } }));
                change(records, 'format', row => ({ ...row, format: 'unknown' }));
                change(records, 'config', row => {
                    row.results.generatedFor.config = { setpoint: { items_per_second: 1 } };
                    return row;
                });
            };
        });
    });
    const failed = await load(after, 'failed');
    const readAborted = await load(after, 'read-abort');
    const closed = await load(after, 'closed');
    const visit = await page.evaluate(async () => {
        await db.put({ generatedFor: { key: 'visit' }, stopped: false, alternatives: [] }, null, 1);
        return (await db.get('visit'))?.generatedFor.key;
    });
    const aborted = await load(after, 'abort');
    const readable = await page.evaluate(async () => [
        (await db.get('original'))?.alternatives[0].blueprintString,
        db.entries().find(row => row.key === 'quarantine')?.pick,
        db.entries().find(row => row.key === 'kepler')?.pick,
        db.has('experimental'), db.has('invalid'), db.has('foreign'), db.has('config'), db.has('format'), await db.get('format'), await db.get('config'),
    ]);
    const repaired = await load(after, 'race');
    const snapshot = () => page.evaluate(async () => {
        const key = storage.readShownMarker();
        const record = await db.get(key);
        const pick = db.entries().find(entry => entry.key === key)?.pick;
        const selected = storage.cache.selectionAfterRun(record.alternatives, pick, 0);
        const edited = structuredClone(record.generatedFor.config ?? { setpoint: { item: record.generatedFor.item, items_per_second: 1 } });
        edited.setpoint.items_per_second += 1;
        const other = storage.generatedForOf(edited).key;
        if (other === key) throw Error('Edited setpoint reused the original key');
        return [key, pick?.id, record.alternatives[selected.index]?.blueprintString, await db.get(other),
            db.has('invalid'), db.entries().find(entry => entry.key === 'quarantine')?.pick,
            (await db.get('quarantine'))?.alternatives[0].blueprintString,
            db.entries().find(row => row.key === 'kepler')?.pick, db.has('experimental'),
            db.entries().find(row => row.key === 'race')?.pick?.label];
    });
    const initial = await snapshot();
    const disk = await page.evaluate(() => new Promise((ok, fail) => {
        const open = indexedDB.open('clock-generator-results');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
            const connection = open.result;
            const tx = connection.transaction('records');
            const rows = tx.objectStore('records');
            const keys = rows.getAllKeys();
            const concurrent = rows.get('race');
            tx.onabort = () => fail(tx.error);
            tx.oncomplete = () => {
                connection.close();
                ok([keys.result, concurrent.result?.results.alternatives[0].blueprintString]);
            };
        };
    }));
    const legacy = await page.evaluate(async () => {
        const bytes = () => db.entries().find(entry => entry.key === 'original').bytes;
        const initial = bytes();
        await db.setPick('original', null);
        const cleared = bytes();
        await db.setPick('original', { id: 'a', label: 'A' });
        return [initial, cleared, bytes()];
    });
    const output = await page.evaluate(async () => {
        const saved = await db.get('original');
        const second = { ...saved.alternatives[0], id: 'b', occurrence: 'run/second',
            blueprintString: 'candidate book', install: { book: true }, assessment: { holds: true } };
        const generatedFor = storage.generatedForOf({ setpoint: { item: saved.generatedFor.item, items_per_second: 2, copies: 1 },
            machines: [], inserters: [], belts: [], chests: [] }, 2);
        const fresh = { ...saved, generatedFor,
            alternatives: [...saved.alternatives, second] };
        const make_pick = Reflect.get(storage.cache, 'pickOf');
        const pick = make_pick ? make_pick(second, 'B') : { id: 'b', label: 'B' };
        await db.put(fresh, pick, 2);
        storage.writeShownMarker(generatedFor.key);
        await db.put({ ...fresh, planner: 'experimental', alternatives: [
            { ...second, blueprintString: 'experimental' }] }, null, 3);
        await db.setPick(generatedFor.key, { id: 'b', label: 'Expired', planner: 'experimental' });
        return { key: generatedFor.key, identity: pick.output };
    });
    const refused = await page.evaluate(async () => {
        const proto = IDBObjectStore.prototype;
        const put = proto.put;
        let refusals = 0;
        proto.put = function (...args) {
            if (this.name === 'entries') {
                refusals++;
                throw new DOMException('No space', 'QuotaExceededError');
            }
            return put.apply(this, args);
        };
        const pick = () => db.entries().find(entry => entry.key === storage.readShownMarker())?.pick?.id;
        try {
            await db.setPick(storage.readShownMarker(), { id: 'a', label: 'A' });
            const changed = pick();
            const record = await db.get(storage.readShownMarker());
            await db.put({ ...record, alternatives: record.alternatives.slice(0, 1) }, null, 4);
            return [refusals, changed, pick(), db.has('original')];
        } finally {
            proto.put = put;
        }
    });
    const clean = await load(after);
    const restored = await snapshot();
    const persisted = await page.evaluate(() => db.entries().find(entry => entry.key === storage.readShownMarker())?.pick?.output);
    assert.equal((await load(before)).persistent, true);
    const rollback = await snapshot();
    assert.deepEqual(failed, { modes: ['readonly'], handler: true, closed: true, persistent: false });
    assert.deepEqual(readAborted, failed);
    assert.deepEqual(aborted, { modes: ['readonly', 'readwrite', 'readonly'], handler: true, closed: false, persistent: true });
    assert.equal(closed.persistent, false);
    assert.equal(visit, 'visit');
    assert.deepEqual(readable, ['plain', null, null, false, false, false, false, false, null, null]);
    assert.deepEqual(disk, [['kepler', 'original', 'quarantine', 'race'], 'newer']);
    assert.ok(legacy[0] > legacy[1] && legacy[0] === legacy[2]);
    assert.ok(refused[0] >= 2);
    assert.deepEqual(refused.slice(1), ['b', 'b', true]);
    assert.equal(repaired.persistent, true);
    assert.deepEqual(clean.modes, ['readonly']);
    assert.deepEqual(initial, ['original', 'a', 'plain', null, false, null, 'plain', null, false, 'New']);
    assert.ok(output.identity && persisted === output.identity);
    const expected = [output.key, 'b', 'candidate book', null, false, null, 'plain', null, false, 'New'];
    assert.deepEqual(restored, expected);
    assert.deepEqual(rollback, expected);

    // Neither a successful readonly scan nor a committed repair can revive a closed connection.
    for (const mode of ['upgrade-scan', 'unexpected-close']) {
        const scan = await load(after, mode);
        assert.deepEqual(scan, { modes: ['readonly'], handler: true, closed: true, persistent: false });
    }
    await page.evaluate(() => new Promise((ok, fail) => {
        const open = indexedDB.open('clock-generator-results');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
            const disk = open.result;
            const tx = disk.transaction('entries', 'readwrite');
            const entries = tx.objectStore('entries');
            const request = entries.get('quarantine');
            request.onsuccess = () => entries.put({ ...request.result, pick: '' });
            tx.onabort = () => { disk.close(); fail(tx.error); };
            tx.oncomplete = () => { disk.close(); ok(); };
        };
    }));
    const duringRepair = await load(after, 'upgrade-repair');
    assert.deepEqual(duringRepair, { modes: ['readonly', 'readwrite'], handler: true, closed: true, persistent: false });
    assert.equal(await page.evaluate(async () => {
        await db.put({ generatedFor: { key: 'visit' }, stopped: false, alternatives: [] }, null, 1);
        return (await db.get('visit'))?.generatedFor.key;
    }), 'visit');
    const reopened = await load(after);
    assert.deepEqual(reopened.modes, ['readonly']);
    assert.deepEqual(await snapshot(), expected);

    // Inject quota errors into real transactions. Neither case relies on the browser's free disk space.
    for (const mode of ['aborted-put', 'async-abort']) {
        const verdict = await page.evaluate(async mode => {
            const source = await db.get('original');
            const copy = key => ({ ...source, generatedFor: { ...source.generatedFor, key } });
            await db.put(copy('oldest'), null, 0);
            if (!db.has('oldest')) throw Error('missing eviction witness');
            const proto = IDBObjectStore.prototype;
            const put = proto.put;
            let attempts = 0;
            proto.put = function (...args) {
                if (this.name === 'entries' && ++attempts === 1) {
                    const tx = this.transaction;
                    const quota = new DOMException('Injected quota refusal', 'QuotaExceededError');
                    if (mode === 'aborted-put') {
                        tx.abort();
                        throw quota;
                    }
                    const request = put.apply(this, args);
                    Object.defineProperty(tx, 'error', { value: quota });
                    queueMicrotask(() => tx.abort());
                    return request;
                }
                return put.apply(this, args);
            };
            try {
                await db.put(copy(mode), null, 10);
            } finally {
                proto.put = put;
            }
            return [attempts, db.has('oldest'), (await db.get(mode))?.generatedFor.key];
        }, mode);
        assert.deepEqual(verdict, [2, false, mode]);
        assert.equal((await load(after)).persistent, true);
        assert.deepEqual(await page.evaluate(async key => [db.has('oldest'), (await db.get(key))?.generatedFor.key], mode), [false, mode]);
        assert.deepEqual(await snapshot(), expected);
    }
} finally {
    await browser.close();
}
