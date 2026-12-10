import { describe, expect, it, vi } from 'vitest';
import { readCommittedJson, writeCommitted } from '../../../clock-generator/tests/committed-data.cjs';
import * as reference from './generationReference';

const { process } = globalThis as unknown as { process: {
    getBuiltinModule(name: 'node:zlib'): { deflateSync(input: Uint8Array): Uint8Array };
    getBuiltinModule(name: 'node:fs'): {
        mkdtempSync(prefix: string): string;
        readFileSync(file: string, encoding: 'utf8'): string;
        readFileSync(file: string): Uint8Array;
        writeFileSync(file: string, text: string): void;
        rmSync(file: string, options: { recursive: true; force: true }): void;
    };
    getBuiltinModule(name: 'node:os'): { tmpdir(): string };
} };
const { deflateSync } = process.getBuiltinModule('node:zlib');
const fs = process.getBuiltinModule('node:fs');
const { tmpdir } = process.getBuiltinModule('node:os');

/** A blueprint string as the generator writes one: `0` and the base64 of the deflated JSON, made by `version` */
function blueprint(version: string, label = 'a clock'): string {
    const text = JSON.stringify({ blueprint: { label, description: `Made by Clock Generator ${version}` } });
    const bytes = deflateSync(new TextEncoder().encode(text));
    return `0${btoa(String.fromCharCode(...bytes))}`;
}

const indented = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe('frozen', () => {
    it.each(['utility', 'chemical', 'electromagnetic'] as const)('gives the committed form of the %s reference again', name => {
        expect(reference.frozen).toBeTypeOf('function');
        const raw = readCommittedJson(new URL(`./worker-reference/${name}.json.zst`, import.meta.url));
        expect(reference.frozen(reference.generationReference(name))).toStrictEqual(raw);
    });

    it('tags what restore reads, and throws on a value restore could not read back', () => {
        expect(reference.frozen).toBeTypeOf('function');
        expect(reference.frozen([undefined, Int32Array.of(-1, 2), Uint8Array.of(3), Uint32Array.of(4), { a: null, b: 'x', c: 1.5 }]))
            .toStrictEqual([{ $type: 'undefined' }, { $type: 'Int32Array', values: [-1, 2] }, { $type: 'Uint8Array', values: [3] },
                { $type: 'Uint32Array', values: [4] }, { a: null, b: 'x', c: 1.5 }]);
        for (const value of [-0, NaN, Infinity, new Map([[1, 2]]), new Set([1]), Float64Array.of(1), { $type: 'undefined' }])
            expect(() => reference.frozen({ value })).toThrow();
    });

    it('throws on an array with a hole, which JSON would write as null', () => {
        expect(reference.frozen).toBeTypeOf('function');
        const sparse = new Array<number>(3);
        sparse[0] = 1;
        sparse[2] = 3;
        expect(() => reference.frozen({ value: sparse })).toThrow('$.value[1]: the reference cannot hold an array with a hole');
    });
});

describe('refreshedReference', () => {
    const old = [{ type: 'planned', run: { blueprintString: blueprint('0.33.0'), wake_ups: 4 } }, { selected: 'a', order: ['a'] }];

    it('is undefined when only the generator version of a blueprint differs', () => {
        expect(reference.refreshedReference).toBeTypeOf('function');
        const fresh = [{ type: 'planned', run: { blueprintString: blueprint('0.34.0'), wake_ups: 4 } }, { selected: 'a', order: ['a'] }];
        expect(reference.refreshedReference(old, fresh)).toBeUndefined();
    });

    it('gives the fresh value with an added member, the old blueprint string kept', () => {
        expect(reference.refreshedReference).toBeTypeOf('function');
        const fresh = [{ type: 'planned', run: { blueprintString: blueprint('0.34.0'), wake_ups: 4, drops: 2 } }, { selected: 'a', order: ['a'] }];
        expect(reference.refreshedReference(old, fresh)).toStrictEqual(
            [{ type: 'planned', run: { blueprintString: blueprint('0.33.0'), wake_ups: 4, drops: 2 } }, { selected: 'a', order: ['a'] }]);
    });

    it('counts an added member whose value is undefined as a change', () => {
        expect(reference.refreshedReference).toBeTypeOf('function');
        const fresh = [{ type: 'planned', run: { blueprintString: blueprint('0.33.0'), wake_ups: 4, drops: undefined } }, { selected: 'a', order: ['a'] }];
        expect(reference.refreshedReference(old, fresh)).toStrictEqual(
            [{ type: 'planned', run: { blueprintString: blueprint('0.33.0'), wake_ups: 4, drops: { $type: 'undefined' } } }, { selected: 'a', order: ['a'] }]);
    });

    it('takes a blueprint that changed beyond its version fresh', () => {
        expect(reference.refreshedReference).toBeTypeOf('function');
        const changed = blueprint('0.34.0', 'another clock');
        const fresh = [{ type: 'planned', run: { blueprintString: changed, wake_ups: 4 } }, { selected: 'a', order: ['a'] }];
        expect(reference.refreshedReference(old, fresh)).toStrictEqual(
            [{ type: 'planned', run: { blueprintString: changed, wake_ups: 4 } }, { selected: 'a', order: ['a'] }]);
    });
});

describe('referenceDifferences', () => {
    it('lists added, removed and changed paths, and no blueprint that differs by its version only', () => {
        expect(reference.referenceDifferences).toBeTypeOf('function');
        const old = { kept: 1, gone: 2, moved: 3, plan: { blueprintString: blueprint('0.33.0') }, other: { blueprintString: blueprint('0.33.0') },
            list: [1, 2], hole: undefined };
        const fresh = { kept: 1, moved: 4, plan: { blueprintString: blueprint('0.34.0') }, other: { blueprintString: blueprint('0.34.0', 'another clock') },
            list: [1, 2, 3], added: 5 };
        expect(reference.referenceDifferences(old, fresh)).toEqual([
            { path: '$.gone', kind: 'removed' },
            { path: '$.moved', kind: 'changed' },
            { path: '$.other.blueprintString', kind: 'changed' },
            { path: '$.list[2]', kind: 'added' },
            { path: '$.hole', kind: 'removed' },
            { path: '$.added', kind: 'added' },
        ]);
        expect(reference.referenceDifferences(old, { ...old, plan: { blueprintString: blueprint('0.34.0') } })).toEqual([]);
    });
});

describe('referenceText', () => {
    const value = [{ type: 'planned', wake_ups: 4 }];

    it('keeps a minified file minified', () => {
        expect(reference.referenceText).toBeTypeOf('function');
        expect(reference.referenceText(value, '[{"type":"planned","wake_ups":3}]')).toBe('[{"type":"planned","wake_ups":4}]');
    });

    it('keeps an indented file indented by two spaces, with a newline at the end', () => {
        expect(reference.referenceText).toBeTypeOf('function');
        expect(reference.referenceText(value, indented([{ type: 'planned', wake_ups: 3 }]))).toBe(indented(value));
    });
});

describe('refreshReferenceFiles', () => {
    // two references in a disposable folder: `same` indented, `moved` minified, each with its Check file
    const generation = (wake_ups: number, version: string) =>
        [{ type: 'planned', run: { blueprintString: blueprint(version), wake_ups, column: Int32Array.of(1, 2), hole: undefined } }, { selected: 'a', order: ['a'] }];
    const committed = (wake_ups: number) =>
        [{ type: 'planned', run: { blueprintString: blueprint('0.33.0'), wake_ups, column: { $type: 'Int32Array', values: [1, 2] }, hole: { $type: 'undefined' } } },
            { selected: 'a', order: ['a'] }];

    function folderOf(): string {
        const folder = fs.mkdtempSync(`${tmpdir()}/worker-reference-`);
        writeCommitted(`${folder}/same.json.zst`, indented(committed(4)));
        writeCommitted(`${folder}/moved.json.zst`, JSON.stringify(committed(4)));
        fs.writeFileSync(`${folder}/same-check.json`, indented({ ok: true, errors: [] }));
        fs.writeFileSync(`${folder}/moved-check.json`, indented({ ok: true, errors: [] }));
        return folder;
    }

    /** A writer that writes the files, with a spy on each kind of write */
    function spiedWriter() {
        return {
            committed: vi.fn((file: string, text: string) => writeCommitted(file, text)),
            plain: vi.fn((file: string, text: string) => fs.writeFileSync(file, text)),
        };
    }

    it('writes nothing when the values are unchanged, the generator version in blueprints aside', () => {
        expect(reference.refreshReferenceFiles).toBeTypeOf('function');
        const folder = folderOf();
        try {
            const write = spiedWriter();
            const printed = reference.refreshReferenceFiles(folder, [
                { name: 'same', generation: generation(4, '0.34.0'), check: { ok: true, errors: [] } },
                { name: 'moved', generation: generation(4, '0.33.0'), check: { ok: true, errors: [], note: undefined } },
            ], write);
            expect(write.committed).not.toHaveBeenCalled();
            expect(write.plain).not.toHaveBeenCalled();
            expect(printed).toEqual(['same.json.zst: unchanged', 'same-check.json: unchanged', 'moved.json.zst: unchanged', 'moved-check.json: unchanged']);
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });

    it('writes a changed generation in its old text form, and a changed Check, and nothing else', () => {
        expect(reference.refreshReferenceFiles).toBeTypeOf('function');
        const folder = folderOf();
        try {
            const write = spiedWriter();
            const printed = reference.refreshReferenceFiles(folder, [
                { name: 'same', generation: generation(4, '0.34.0'), check: { ok: false, errors: ['late'] } },
                { name: 'moved', generation: generation(5, '0.34.0'), check: { ok: true, errors: [] } },
            ], write);
            expect(write.committed.mock.calls).toEqual([[`${folder}/moved.json.zst`, JSON.stringify(committed(5))]]);
            expect(write.plain.mock.calls).toEqual([[`${folder}/same-check.json`, indented({ ok: false, errors: ['late'] })]]);
            expect(readCommittedJson(`${folder}/moved.json.zst`)).toStrictEqual(committed(5));
            expect(fs.readFileSync(`${folder}/same-check.json`, 'utf8')).toBe(indented({ ok: false, errors: ['late'] }));
            expect(printed).toEqual([
                'same.json.zst: unchanged',
                'same-check.json: 2 differences',
                '  changed $.ok',
                '  added $.errors[0]',
                'moved.json.zst: 1 difference',
                '  changed $[0].run.wake_ups',
                'moved-check.json: unchanged',
            ]);
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });

    it('stops on a sparse array against its dense form, and writes nothing', () => {
        expect(reference.refreshReferenceFiles).toBeTypeOf('function');
        const folder = fs.mkdtempSync(`${tmpdir()}/worker-reference-`);
        try {
            writeCommitted(`${folder}/sparse.json.zst`, JSON.stringify([]));
            fs.writeFileSync(`${folder}/sparse-check.json`, indented({ ok: true, errors: [] }));
            const write = spiedWriter();
            expect(() => reference.refreshReferenceFiles(folder, [
                { name: 'sparse', generation: new Array<unknown>(1), check: { ok: true, errors: [] } },
            ], write)).toThrow('$[0]: the reference cannot hold an array with a hole');
            expect(write.committed).not.toHaveBeenCalled();
            expect(write.plain).not.toHaveBeenCalled();
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });

    it('checks every example before it writes, so a later rejected example leaves every file as it was', () => {
        expect(reference.refreshReferenceFiles).toBeTypeOf('function');
        const folder = folderOf();
        try {
            const names = ['same.json.zst', 'same-check.json', 'moved.json.zst', 'moved-check.json'];
            const before = names.map(name => fs.readFileSync(`${folder}/${name}`));
            const write = spiedWriter();
            expect(() => reference.refreshReferenceFiles(folder, [
                // changed in both files: written if the refresh wrote before it checked the next example
                { name: 'same', generation: generation(5, '0.34.0'), check: { ok: false, errors: ['late'] } },
                { name: 'moved', generation: new Array<unknown>(1), check: { ok: true, errors: [] } },
            ], write)).toThrow('$[0]: the reference cannot hold an array with a hole');
            expect(write.committed).not.toHaveBeenCalled();
            expect(write.plain).not.toHaveBeenCalled();
            expect(names.map(name => fs.readFileSync(`${folder}/${name}`))).toEqual(before);
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });

    it('stops on a Check with an array the reference cannot hold, before JSON would change it, and writes nothing', () => {
        expect(reference.refreshReferenceFiles).toBeTypeOf('function');
        const folder = fs.mkdtempSync(`${tmpdir()}/worker-reference-`);
        try {
            writeCommitted(`${folder}/extra.json.zst`, JSON.stringify([1]));
            fs.writeFileSync(`${folder}/extra-check.json`, indented({ ok: true, errors: [] }));
            const write = spiedWriter();
            expect(() => reference.refreshReferenceFiles(folder, [
                { name: 'extra', generation: [1], check: { ok: true, errors: Object.assign([], { note: 'not an index' }) } },
            ], write)).toThrow('$.errors.note: the reference cannot hold an array member that is not an index');
            expect(write.committed).not.toHaveBeenCalled();
            expect(write.plain).not.toHaveBeenCalled();
        } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    });
});

describe('frozen arrays', () => {
    it('rejects an array with an own enumerable member that is not an index, which structured clone keeps and JSON drops', () => {
        expect(reference.frozen).toBeTypeOf('function');
        const value = structuredClone(Object.assign([1], { note: 'kept by structured clone' }));
        expect(value.note).toBe('kept by structured clone');
        expect(() => reference.frozen(value)).toThrow('$.note: the reference cannot hold an array member that is not an index');
    });

    it('rejects an array with an own enumerable symbol member', () => {
        expect(reference.frozen).toBeTypeOf('function');
        const value = Object.assign([1], { [Symbol('note')]: 'a symbol' });
        expect(() => reference.frozen(value)).toThrow('the reference cannot hold an array member that is not an index');
    });

    it('rejects an array whose index is not enumerable, so its own enumerable keys are not its indices', () => {
        const value = Object.defineProperty([1], '0', { enumerable: false });
        expect(Object.keys(value)).toEqual([]);
        expect(() => reference.frozen(value)).toThrow('$[0]: the reference cannot hold an array with a hole');
    });

    it('rejects, for a Check, an array member that is undefined, which JSON writes as null', () => {
        expect(() => reference.checkJsonProblem({ values: [undefined] })).toThrow('$.values[0]: a Check cannot hold undefined in an array');
        expect(() => reference.checkJsonProblem({ values: [1], left: undefined })).not.toThrow();
    });

    it('takes a dense array whose only own members are its indices', () => {
        expect(reference.frozen).toBeTypeOf('function');
        expect(reference.frozen([1, undefined, 'a'])).toEqual([1, { $type: 'undefined' }, 'a']);
    });
});
