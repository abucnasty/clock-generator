// Vitest runs each test file in a process of its own, with its own copy of the game data, so no file sees what another one
// changed. That is its default: this checks that vitest.config.ts changes it neither for all projects nor for one. The one exception is
// `unit-shared`, whose files are named one by one and checked for what they leave behind (shared-tests.test.ts).
import { expect, it } from 'vitest';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import unit_config from '../../vitest.config';

it('has the same isolation in every project but the one whose files share their processes', () => {
    const isolationOf = ({ test }: { test?: { isolate?: boolean; pool?: unknown } }) => [test?.isolate, test?.pool];
    const projects = unit_config.test!.projects as TestProjectInlineConfiguration[];
    const shared = projects.filter(it => it.test?.name === 'unit-shared');
    expect(shared.map(isolationOf)).toEqual([[false, undefined]]);
    // Vitest's own setting: a process for each file
    for (const it of [unit_config, ...projects.filter(it => !shared.includes(it))]) expect(isolationOf(it as Parameters<typeof isolationOf>[0])).toEqual([undefined, undefined]);
});
