import { entityKindOf } from '@/utils/layoutSizes';
import { beltTool } from '../drawing/beltTool';
import { placeTool } from './placeTool';

/**
 * What Add entity offers: every prototype that the import reads and that the game has an item for, by group. The beacons are
 * not here: a part adds a group with a tool of its own. The icon of a group is that of the tool most builds take from it.
 */
const GROUPS: readonly { label: string; icon: string; names: readonly string[] }[] = [
    { label: 'Machines', icon: 'assembling-machine-3', names: [
        'assembling-machine-1', 'assembling-machine-2', 'assembling-machine-3', 'stone-furnace', 'steel-furnace', 'electric-furnace', 'chemical-plant', 'oil-refinery', 'centrifuge',
        'foundry', 'electromagnetic-plant', 'cryogenic-plant', 'biochamber', 'recycler', 'captive-biter-spawner', 'rocket-silo',
    ] },
    { label: 'Inserters', icon: 'stack-inserter', names: ['burner-inserter', 'inserter', 'long-handed-inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter'] },
    { label: 'Belts', icon: 'turbo-transport-belt', names: ['transport-belt', 'fast-transport-belt', 'express-transport-belt', 'turbo-transport-belt'] },
    { label: 'Undergrounds', icon: 'turbo-underground-belt', names: ['underground-belt', 'fast-underground-belt', 'express-underground-belt', 'turbo-underground-belt'] },
    { label: 'Splitters', icon: 'turbo-splitter', names: ['splitter', 'fast-splitter', 'express-splitter', 'turbo-splitter'] },
    { label: 'Loaders', icon: 'turbo-loader', names: ['loader', 'fast-loader', 'express-loader', 'turbo-loader'] },
    { label: 'Chests', icon: 'steel-chest', names: [
        'wooden-chest', 'iron-chest', 'steel-chest', 'passive-provider-chest', 'active-provider-chest', 'storage-chest', 'buffer-chest', 'requester-chest', 'infinity-chest', 'linked-chest', 'bottomless-chest',
    ] },
    { label: 'Vehicles', icon: 'car', names: ['car', 'tank', 'cargo-wagon'] },
    { label: 'Drills', icon: 'big-mining-drill', names: ['burner-mining-drill', 'electric-mining-drill', 'big-mining-drill', 'pumpjack'] },
];

export const PALETTE = GROUPS.flatMap(({ names, ...group }) => names.map(name => entityKindOf(name) === 'belt' ? beltTool(name, group) : placeTool(name, group)));

/** The machines offered on an empty grid */
export const FIRST_MACHINES = PALETTE.filter(({ icon }) => icon === 'assembling-machine-3' || icon === 'electric-furnace' || icon === 'foundry');
