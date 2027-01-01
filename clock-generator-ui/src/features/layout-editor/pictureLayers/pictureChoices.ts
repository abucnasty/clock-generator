import { DEFAULT_LOOK, type PictureLook } from '@/utils/layoutLook';
import type { RateView } from '../editorPart';

/** What the user chose to see in the picture. It belongs to the browser and not to a build. */
export interface PictureChoices {
    look: PictureLook;
    rate_view: RateView;
    /** The layers that were switched, by key; one that is not here is as its part has it at first */
    layers: Readonly<Record<string, boolean>>;
}

/** Where the choices are kept, as the page gives it */
export type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const KEY = 'clock-generator-layout-picture';
const LABELS: readonly PictureLook['inserters']['label'][] = ['none', 'filters', 'numbers', 'hand'];
const BEACONS: readonly PictureLook['beacons'][] = ['selected', 'all', 'off'];

const recordOf = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
/** The defaults with what was saved for each of them */
const switchesOf = <Group extends object>(defaults: Group, saved: unknown): Group =>
    ({ ...defaults, ...Object.fromEntries(Object.entries(recordOf(saved)).filter(([key, on]) => key in defaults && typeof on === 'boolean')) });
const oneOf = <Choice,>(choices: readonly Choice[], saved: unknown, other: Choice): Choice => choices.find(choice => choice === saved) ?? other;

export function readPictureChoices(storage: ChoiceStorage): PictureChoices {
    let saved: Record<string, unknown> = {};
    try { saved = recordOf(JSON.parse(storage.getItem(KEY) ?? 'null')); } catch { /* no storage, or a text of something else */ }
    const { belts, inserters, machines, beacons } = recordOf(saved.look);
    // a label is no switch, so it is read by itself
    const { label, ...ends } = DEFAULT_LOOK.inserters;
    return {
        look: {
            belts: switchesOf(DEFAULT_LOOK.belts, belts), machines: switchesOf(DEFAULT_LOOK.machines, machines),
            inserters: { ...switchesOf(ends, inserters), label: oneOf(LABELS, recordOf(inserters).label, label) },
            beacons: oneOf(BEACONS, beacons, DEFAULT_LOOK.beacons),
        },
        rate_view: saved.rate_view === 'target' ? 'target' : 'max',
        layers: Object.fromEntries(Object.entries(recordOf(saved.layers)).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')),
    };
}

export function writePictureChoices(storage: ChoiceStorage, choices: PictureChoices) {
    try { storage.setItem(KEY, JSON.stringify(choices)); } catch { /* the choices hold until the page is closed */ }
}
