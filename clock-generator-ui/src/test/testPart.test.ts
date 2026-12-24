import { expect, it } from 'vitest';
import { testsWithoutPart } from './testPart';

it('finds each test without a part, at the top or in a group that has none', () => {
    expect(testsWithoutPart(`
if (part === 'main') it('a', () => {});
it('b', () => {});
if (part === 'edits') describe('c', () => {
    it('d', () => {});
});
describe('e', () => {
    if (part === 'main') it('f', () => {});
    it.each([1])('g %s', () => {});
    describe('h', () => {
        it('i', () => {});
    });
});`)).toEqual(["it('b', () => {});", "it.each([1])('g %s', () => {});", "describe('h', () => {"]);
});
