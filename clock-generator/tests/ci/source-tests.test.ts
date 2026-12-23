// The unit tests run the build in dist/. A test that replaces a module or loads the engine anew would do so on the source only,
// and could pass without the engine ever seeing it: ci/source-tests.ts has to list it.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { source_tests } from '../../ci/source-tests';

const root = path.resolve(__dirname, '../..');
/**
 * The calls that do not reach the files Node loads from dist/. `vi.importActual` and `vi.importMock` give the test a module and
 * work on the build; `vi.unmock` and `vi.doUnmock` only take back a `vi.mock` or `vi.doMock`, which is found itself.
 */
const needing_source = new Set(['mock', 'doMock', 'resetModules']);

/** Whether the code calls one of them, wherever the call stands; the same words in a text or a comment are no call */
function needsSource(code: string): boolean {
    if (![...needing_source].some(name => code.includes(name))) return false;
    const calls = (node: ts.Node): boolean => (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && ['vi', 'vitest'].includes(node.expression.expression.text)
        && needing_source.has(node.expression.name.text)) || (ts.forEachChild(node, calls) ?? false);
    return calls(ts.createSourceFile('a.test.ts', code, ts.ScriptTarget.Latest));
}

function testFiles(dir: string): string[] {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return testFiles(file);
        return file.endsWith('.test.ts') && !/\.(generation|game)\.test\.ts$/.test(file) ? [file] : [];
    });
}

describe('ci/source-tests.ts', () => {
    it('lists the unit tests that replace a module or load the engine anew, and no other', () => {
        const needed = ['src', 'tests'].flatMap(testFiles).filter(file => needsSource(fs.readFileSync(path.join(root, file), 'utf8')));
        expect(needed.sort()).toEqual(Object.keys(source_tests).sort());
    });

    it.each([
        'vi.mock("./x", () => ({}));',
        '    vi.resetModules();',
        'beforeEach(() => vi.resetModules());',
        'if (fresh) { vi.doMock("./x"); }',
        'vi\n    .mock("./x");',
        'vi.mock<typeof import("./x")>("./x");',
    ])('finds the call in %j', code => expect(needsSource(code)).toBe(true));

    it.each([
        '\'vi.mock("./x");\';',
        '// vi.mock("./x");',
        'vi.spyOn(owner, "run");',
        'const actual = await vi.importActual("./x");',
        'const mocked = await vi.importMock("./x");',
        'vi.unmock("./x"); vi.doUnmock("./x");',
    ])('leaves %j on the build', code => expect(needsSource(code)).toBe(false));
});
