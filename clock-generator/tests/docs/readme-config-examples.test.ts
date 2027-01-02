// The JSON examples of the generator's README are configurations, or parts of one, that this version reads: a whole
// configuration passes the format check and the schema, and a part passes the schema of its key or kind. An example of a
// kind the test does not know fails, so that none is left out without a word.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { parseConfig } from '../../src/config/loader';
import { CONFIG_FORMAT, configFormatProblem } from '../../src/config/format';
import { ChestConfigSchema, ConfigOverridesSchema } from '../../src/config/schema';
import { DrillsConfigSchema, InserterConfigSchema, SetpointListConfigSchema } from '../../src/config/schema-entities';
import { OutputBeltSchema } from '../../src/config/output-belt';

const README = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8');

interface Example { line: number; text: string }
const EXAMPLES: Example[] = [...README.matchAll(/^```json\n([\s\S]*?)^```$/gm)]
    .map(match => ({ line: README.slice(0, match.index).split('\n').length, text: match[1] }));

/** The schema of each key that an example shows alone: `"drills": { ... }` */
const PARTS: Record<string, ZodType> = {
    drills: DrillsConfigSchema, chests: ChestConfigSchema.array(), inserters: InserterConfigSchema.array(),
    output_belt: OutputBeltSchema, overrides: ConfigOverridesSchema,
    setpoints: SetpointListConfigSchema.shape.setpoints, copies: SetpointListConfigSchema.shape.copies,
};

function schemasOf(example: unknown): [string, ZodType, unknown][] {
    if (typeof example !== 'object' || example === null) return [];
    if ('source' in example) return [['inserter', InserterConfigSchema, example]];
    if ('type' in example) return [['chest', ChestConfigSchema, example]];
    return Object.entries(example).map(([key, value]) => [key, PARTS[key], value]);
}

describe('the JSON examples of the README', () => {
    it('has a whole configuration and parts of one', () => {
        expect(EXAMPLES.length).toBeGreaterThan(5);
        expect(EXAMPLES.filter(({ text }) => text.includes('"format"'))).toHaveLength(1);
        expect(README).toContain(`"format": ${CONFIG_FORMAT}\``);
    });

    it.each(EXAMPLES)('the example at line $line is read by this version', async ({ text }) => {
        const example = JSON.parse(text.trimStart().startsWith('{') ? text : `{${text}}`) as Record<string, unknown>;
        if ('format' in example) {
            expect(configFormatProblem(example)).toBeNull();
            await expect(parseConfig(text)).resolves.toBeDefined();
            return;
        }
        const parts = schemasOf(example);
        expect(parts.length).toBeGreaterThan(0);
        for (const [name, schema, value] of parts) {
            expect(schema, `no schema known for ${name}`).toBeDefined();
            const result = schema.safeParse(value);
            expect(result.success ? [] : result.error.issues.map(issue => `${name}.${issue.path.join('.')}: ${issue.message}`)).toEqual([]);
        }
    });
});
