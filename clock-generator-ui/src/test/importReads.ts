import data from 'clock-generator/resources/data-filtered.json';
import { workerAnswerOfEntities } from './madeBuild';

const FOOTPRINTS: Record<string, { type: string; tile_width: number; tile_height: number }> = data.entity_footprint;

/** How much more the import says it read once this entity stands where an inserter drops a machine's product */
const readsOf = (name: string) => {
    const { tile_width, tile_height } = FOOTPRINTS[name];
    const feeds = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: -2.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'inserter', position: { x: -0.5, y: 0.5 }, direction: 12 },
    ];
    const countOf = (...more: object[]) => workerAnswerOfEntities([...feeds, ...more]).read.reduce((sum, { count }) => sum + count, 0);
    return countOf({ entity_number: 3, name, position: { x: tile_width / 2, y: tile_height / 2 }, recipe: 'iron-gear-wheel' }) - countOf();
};

/** Every entity prototype that the import says it reads. It refuses a build with a lab whole, and never clocks a crusher. */
export const namesTheImportReads = (): string[] => Object.keys(FOOTPRINTS).filter(name => FOOTPRINTS[name].type !== 'lab' && readsOf(name) > 0);
