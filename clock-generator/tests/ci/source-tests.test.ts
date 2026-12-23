// The unit tests run the build in dist/. A test that replaces a module or loads the engine anew would do so on the source only,
// and could pass without the engine ever seeing it: ci/source-tests.ts has to list it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { source_tests } from '../../ci/source-tests';

const root = path.resolve(__dirname, '../..');
const call = (...names: string[]) => new RegExp(`^\\s*(?:await )?vi\\.(?:${names.join('|')})\\(`, 'm');
const needs_source = call('mock', 'doMock', 'resetModules');

function testFiles(dir: string): string[] {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return testFiles(file);
        return file.endsWith('.test.ts') && !/\.(generation|game)\.test\.ts$/.test(file) ? [file] : [];
    });
}

describe('ci/source-tests.ts', () => {
    it('lists the unit tests that replace a module or load the engine anew, and no other', () => {
        const needed = ['src', 'tests'].flatMap(testFiles).filter(file => needs_source.test(fs.readFileSync(path.join(root, file), 'utf8')));
        expect(needed.sort()).toEqual(Object.keys(source_tests).sort());
    });

    it('sees the calls at the start of a line, and not the ones in a text', () => {
        expect(needs_source.test('vi.mock("./x", () => ({}));')).toBe(true);
        expect(needs_source.test('    vi.resetModules();')).toBe(true);
        expect(needs_source.test("            'vi.mock(\"../../out/mocked\");',")).toBe(false);
        expect(needs_source.test('vi.spyOn(owner, "run");')).toBe(false);
    });
});
