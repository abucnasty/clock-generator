import type { RegisterFilter } from './editorPart';
import { listedOf, type SettingsKind } from './model/entities';
import { AllRows, KindRows } from './RegisterRows';

const kindFilter = (key: string, label: string, order: number, kinds: readonly SettingsKind[]): RegisterFilter =>
    ({ key, label, order, count: ({ entities }) => listedOf(entities, kinds).length, content: () => <KindRows kinds={kinds} /> });

/** The filters of the frame. Each other part may add one, or put its own in the place of one. */
export const REGISTER_FILTERS: readonly RegisterFilter[] = [
    { key: 'all', label: 'All', order: 0, content: AllRows },
    kindFilter('machines', 'Machines', 10, ['machine']),
    kindFilter('inserters', 'Inserters', 20, ['inserter']),
    kindFilter('belts', 'Belts', 30, ['belt']),
    kindFilter('chests', 'Chests', 40, ['chest']),
    kindFilter('drills', 'Drills', 50, ['drill']),
];
