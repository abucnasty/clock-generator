export interface ShardItem {
    key: string;
    seconds: number;
}

/** What `filesOfShard` reads of a test file of Vitest */
interface TestFile {
    moduleId: string;
    project: { name: string };
}

interface Shard {
    /** From 1, as in `--shard=1/2` */
    index: number;
    count: number;
}

export function estimatedSeconds(shard: readonly ShardItem[], workers?: number): number;
export function assignShards(items: readonly ShardItem[], count: number, workers?: number): ShardItem[][];
export function secondsOf(keys: readonly string[], known: Readonly<Record<string, number>>): Map<string, number>;
export function filesOfShard<File extends TestFile>(files: readonly File[], root: string, shard: Shard, durations: Readonly<Record<string, number>>, source: string): File[];
