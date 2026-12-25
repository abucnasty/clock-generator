// The state changes and the final history of an answer are checked by hand (core-run-wire.ts `transitionsRead`, `finalHistoryRead`), and only what
// those checks do not accept goes to the schemas. Here the schemas read the histories of real runs too: the last run that each frozen build makes
// (tests/core/frozen/, README.md), asked again with its histories. The hand checks have to accept each, and give what the schemas give.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { expect, test } from 'vitest';
import type { Config } from '../../src/config';
import { finalHistoryOf, transitionsOf } from '../../src/crafting/plan/core-result-stock';
import { finalHistoryRead, transitionsRead, wire_final_history, wire_transitions } from '../../src/crafting/plan/core-run-wire';
import { decodeCorpus, decodeCorpusValue } from '../../src/crafting/plan/run-corpus';
import { createEntityRegistryFromConfig } from '../../src/crafting/sequence/config-registry';
import { recordedCoreRun } from './core-backend';

const recordsOf = (file: string): any[] => zlib.zstdDecompressSync(fs.readFileSync(path.join(__dirname, 'frozen', file))).toString('utf8')
    .split('\n').filter(line => line.length > 0).map(line => JSON.parse(line));

test('the histories of real runs are accepted by hand, and are what the schemas make of them', () => {
    const configs = new Map<string, string>();
    const last_run = new Map<string, { config: string; copies?: string; options: string }>();
    for (const record of recordsOf('requests.jsonl.zst')) {
        if (record.sha256 !== undefined) configs.set(record.sha256, record.text);
        else last_run.set(record.job, record);
    }
    expect(last_run.size).toBeGreaterThan(30);
    let changes = 0, transfers = 0;
    for (const [job, request] of last_run) {
        const config = configs.get(request.config)!;
        // a run of all copies of a build comes with its copies record
        const copies = request.copies && configs.get(request.copies);
        const answer = recordedCoreRun(JSON.stringify({ config, options: request.options, copies, members: { final_history: true, transitions: true } }));
        const states = decodeCorpusValue(answer.transitions);
        const history = decodeCorpusValue(answer.final_history);
        expect(transitionsRead(states), job).toBe(states);
        expect(finalHistoryRead(history), job).toBe(history);
        const states_by_schema = wire_transitions.parse(states);
        const history_by_schema = wire_final_history.parse(history);
        // the schema leaves out what it does not know of a reason (its code), which nothing reads
        expect(states, job).toMatchObject(states_by_schema);
        expect(history_by_schema, job).toEqual(history);
        const registry = createEntityRegistryFromConfig(decodeCorpus(config) as Config);
        const read = transitionsOf(registry, answer.transitions);
        expect(read, job).toEqual(transitionsOf(registry, states_by_schema));
        read.entities.forEach((entity, index) => {
            const row = states_by_schema.entities[index];
            for (const column of ['tick', 'from', 'to', 'state_tick', 'state'] as const) expect(Array.from(entity.columns[column]), `${job} ${column}`).toEqual(row[column]);
            expect(entity.columns.reason).toHaveLength(row.reason.length);
            changes += row.tick.length;
        });
        expect(finalHistoryOf(registry, answer.final_history), job).toEqual(finalHistoryOf(registry, history_by_schema));
        for (const [, rows] of history_by_schema) transfers += rows.length;
    }
    expect(changes).toBeGreaterThan(1_000);
    expect(transfers).toBeGreaterThan(1_000);
});
