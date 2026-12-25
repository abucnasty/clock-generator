// What the tests of the maker log share: a job generated as the blast generates it, and its log read back.
import fs from 'fs'; import path from 'path';
import type { Config } from '../../../src/config';
import { type MakerLogEvent } from '../../../src/crafting/run-log/maker-log';
import { generatedWithMakerLog, makerLogFolder } from './blast-log';
import { generateClockAlternatives } from '../../../src/crafting/alternatives/alternatives';

export const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/** A test file's own folder in the package's scratch folder, which git ignores: files that run at once must not clear each other's */
export const scratchFolder = (name: string) => path.resolve(__dirname, '../../../.scratch', name);

/** The generation of a job as the blast makes it, with the log a run with BLAST_LOG=1 writes, or without */
export function generatedConfig(key: string, name: string, config: Config, env: Record<string, string>, out: string) {
    return generatedWithMakerLog(env, out, { key, group: 'config', name },
        (sink, repeat_check) => generateClockAlternatives(config, { logger: quiet, ...(sink && { makerLog: sink }), ...(repeat_check && { maker_log_repeat_check: true }) }));
}

export const readLog = (out: string, key: string): MakerLogEvent[] =>
    fs.readFileSync(path.join(makerLogFolder(out), `${key}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line));
