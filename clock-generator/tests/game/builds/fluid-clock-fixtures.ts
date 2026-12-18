import { readFileSync } from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { parseConfig } from '../../../src/config/loader';
import type { ParsedConfig } from '../../../src/config/schema';

type Metal = 'iron' | 'copper';
type Arm = { id: number; prototype?: string; stack_size: number };

function fluidClockConfig(metal: Metal, rate?: number, change?: Arm) {
    // The saved run-2 recording configs are the inputs for both the recording jobs and the model variants.
    const file = path.join(__dirname, 'fluid-clock-configs', `${metal}.json.zst`);
    const config = JSON.parse(zstdDecompressSync(readFileSync(file)).toString('utf8'));
    if (rate !== undefined) config.setpoint.items_per_second = rate;
    if (change !== undefined) {
        config.inserters = config.inserters.map((arm: Arm) => arm.id === change.id ? { ...arm, ...change } : arm);
    }
    return parseConfig(JSON.stringify(config));
}

export function fluidClockJobs(): { group: 'fluid'; name: string; config: () => Promise<ParsedConfig> }[] {
    const job = (name: string, metal: Metal, rate?: number, arm?: Arm) => ({
        group: 'fluid' as const, name, config: () => fluidClockConfig(metal, rate, arm),
    });
    const fast_ore = { id: 1, prototype: 'fast-inserter', stack_size: 3 };
    const more_calcite = { id: 2, stack_size: 3 };
    return [
        job('iron-recording', 'iron'),
        job('copper-recording', 'copper'),
        job('iron-sweep-001-plain', 'iron', 24),
        job('iron-sweep-002-plain', 'iron', 22.5),
        job('iron-sweep-066-fast-ore', 'iron', 25, fast_ore),
        job('iron-sweep-110-standard-plate-arm', 'iron', 25, { id: 3, prototype: 'inserter', stack_size: 4 }),
        job('iron-sweep-206-calcite', 'iron', 25, more_calcite),
        job('iron-sweep-208-calcite', 'iron', 15, more_calcite),
        job('copper-fast-ore', 'copper', 25, fast_ore),
    ];
}
