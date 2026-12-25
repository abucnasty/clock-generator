// Vitest runs each test file in a process of its own, with its own copy of the game data, so no file sees what another one
// changed. That is its default: this checks that vitest.config.ts changes it neither for all projects nor for one.
import { expect, it } from 'vitest';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import unit_config from '../../vitest.config';

it('has the same isolation in every project', () => {
    const isolationOf = ({ test }: { test?: { isolate?: boolean; pool?: unknown } }) => [test?.isolate, test?.pool];
    const projects = unit_config.test!.projects as TestProjectInlineConfiguration[];
    // Vitest's own setting: a process for each file
    for (const it of [unit_config, ...projects]) expect(isolationOf(it as Parameters<typeof isolationOf>[0])).toEqual([undefined, undefined]);
});
