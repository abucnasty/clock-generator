// The advanced circuit sample at 240 a second on one copy, with its electronic circuits made inside the build: a row of four
// advanced circuit plants, each fed copper cable by a foundry of its own, plastic by the one cryogenic plant and electronic
// circuits by one electronic circuit plant, which takes iron plate off a belt and copper cable from each foundry. Both plants
// are at +175%, so each multiplies its recipe's yield by 11/4 and the plan's hands have denominators 1, 11 and 121. Each foundry
// also gives copper cable to a void chest (an infinity chest that removes what it is given), so that under a supply cut that part of
// the build works on. Built in code from the sample's machines, belts and hands (variant-jobs.ts); it is not a sample of the UI.
import type { Config } from '../../../src/config/schema';
import { config_paths } from '../../../src/config/config-paths';
import { loadConfigFromFile } from '../../../src/config/loader';

type Machine = Config['machines'][number];
type Belt = Config['belts'][number];
type Inserter = Config['inserters'][number];

const PLANTS = 4;
/** The advanced circuit plants' and the electronic circuit plant's crafting speed: one copy makes the 240 a second the sample's three did */
const PLANT_SPEED = 150;
const CIRCUIT_PLANT_SPEED = 40;
const CRYOGENIC_PLANT = 3;
const CIRCUIT_PLANT = 6;
const COAL_BELT = 3;
const IRON_BELT = 6;
const VOID_CHEST = 1;

const item = (name: string) => ({ name, quality: 'normal' as const });

export async function circuitPlantChain(): Promise<Config> {
    const sample = await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240);
    const machineOf = (recipe: string): Machine => sample.machines.find(machine => machine.recipe.name === recipe)!;
    const beltOf = (ingredient: string): Belt => sample.belts.find(belt => belt.lanes.some(lane => lane.ingredient?.name === ingredient))!;
    const stack_size = sample.inserters[0].stack_size;
    const [foundry, plant, cryogenic] = [machineOf('casting-copper-cable'), machineOf('advanced-circuit'), machineOf('plastic-bar')];
    const [coal, output, circuits] = [beltOf('coal'), beltOf('advanced-circuit'), beltOf('electronic-circuit')];
    const machine = (id: number, of: Machine, change: Partial<Machine> = {}): Machine => ({ ...of, id, ...change });
    const end = (type: 'machine' | 'belt' | 'chest', id: number) => ({ type, id });
    const inserters: Inserter[] = [];
    const hand = (source: Inserter['source'], sink: Inserter['sink'], carried: string, id = inserters.length + 1) =>
        inserters.push({ id, source, sink, stack_size, filters: [item(carried)] } as Inserter);
    const machines: Machine[] = [
        machine(CRYOGENIC_PLANT, cryogenic),
        machine(CIRCUIT_PLANT, plant, { recipe: item('electronic-circuit'), crafting_speed: CIRCUIT_PLANT_SPEED }),
    ];
    // the sample's electronic circuit belt, its lane of iron plate: the circuit plant's supply
    const belts: Belt[] = [{ ...coal, id: COAL_BELT },
        { ...circuits, id: IRON_BELT, lanes: circuits.lanes.map(lane => lane.ingredient === null ? lane : { ...lane, ingredient: item('iron-plate') }) as Belt['lanes'] }];
    hand(end('belt', COAL_BELT), end('machine', CRYOGENIC_PLANT), 'coal');
    hand(end('belt', IRON_BELT), end('machine', CIRCUIT_PLANT), 'iron-plate');
    const foundries: number[] = [];
    for (let k = 0; k < PLANTS; k++) {
        const [ac, cable, out] = [10 + 2 * k, 11 + 2 * k, 20 + k];
        foundries.push(cable);
        machines.push(machine(ac, plant, { crafting_speed: PLANT_SPEED }), machine(cable, foundry));
        belts.push({ ...output, id: out });
        hand(end('machine', cable), end('machine', ac), 'copper-cable');
        hand(end('machine', CRYOGENIC_PLANT), end('machine', ac), 'plastic-bar');
        hand(end('machine', CIRCUIT_PLANT), end('machine', ac), 'electronic-circuit');
        hand(end('machine', ac), end('belt', out), 'advanced-circuit');
    }
    for (const cable of foundries) hand(end('machine', cable), end('machine', CIRCUIT_PLANT), 'copper-cable');
    foundries.forEach((cable, k) => hand(end('machine', cable), end('chest', VOID_CHEST), 'copper-cable', 90 + k));
    return {
        ...sample,
        setpoint: { item: sample.setpoint.item, items_per_second: sample.setpoint.items_per_second, copies: 1 },
        machines, belts, inserters,
        chests: [{ type: 'infinity-chest', id: VOID_CHEST, item_filter: [], remove_unfiltered_items: true }],
    } as Config;
}
