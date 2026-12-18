import type { BlueprintGenerationResult } from 'clock-generator/browser';
import { combinatorLetters, ItemSet, type CombinatorLetter, type ItemRef } from 'clock-generator/light';
import { firstLineOf, itemsInWiringLine, wiringItemOf, wiringRowKey } from '../utils/installSteps';

type BlueprintEntity = BlueprintGenerationResult['blueprint']['entities'][number];

/** What the install steps of a clock need to know about its blueprint, as plain data that crosses `postMessage` */
export interface ClockInstallFacts {
    /** The exported string is a book: the modulo clock first, the full-window clock second */
    book: boolean;
    /**
     * Per combinator that switches inserters on: the config ids of the inserters wired to it, ascending. Rows ordered by
     * their first id. Empty when every inserter is left always enabled
     */
    wiring: number[][];
    /**
     * Per combinator that switches mining drills on: the config ids of its drills, ascending, rows by their first id.
     * Empty when no drill is on the clock (none in the build, or each one always on)
     */
    drills: number[][];
    /**
     * The first line of the description of each combinator that switches inserters or drills on, as the game shows it
     * (rich text and all), by `wiringRowKey` ("inserter:1,5", "drill:2"). A combinator with no description has none
     */
    lines: Record<string, string>;
    /** Output signals by group, where the first line could not name all of them */
    outputItemsByGroup?: Record<string, ItemRef[]>;
    /**
     * The letter, colour and tag shape of each combinator whose first line ends in one, by `wiringRowKey`: the rule the
     * generator gives that line (`combinatorLetters`), run on the rows above. A combinator of a clock from before the letters
     * has none, and neither has a drill no description names, nor a row with no first line. Absent from a result kept from before this field
     */
    letters?: Record<string, CombinatorLetter>;
}

/** The first line of a drill's combinator description in a clock from before the tags, "Drills 1, 2 for [item=iron-ore] …" */
const DRILL_HEADER = /^Drills? (\d+(?:, \d+)*) for /;
/** A drill's key in the clock's wake windows, "drill:2" */
const DRILL_ID = /^drill:(\d+)$/;

const ordered = (rows: number[][]) => rows
    .map(ids => [...ids].sort((a, b) => a - b))
    .filter(ids => ids.length > 0)
    .sort((a, b) => a[0] - b[0]);

/**
 * The install facts of a generated clock, from the same data the in-game harness wires from: whether the string is a
 * book (`blueprintFileFor` makes one when there is a modulo blueprint) and which inserters each combinator switches on.
 * The schedule leaves drills out, so a drill's combinator is found by its tags (the drills it switches on), or, in a
 * clock from before the tags, by its description; a drill that is always on has none. A combinator that switches
 * nothing on (a part of the clock) has no row.
 */
export function installFactsOf(
    result: Pick<BlueprintGenerationResult, 'modulo_blueprint' | 'schedule' | 'blueprint' | 'clock_windows'>,
): ClockInstallFacts {
    const described = result.blueprint.entities.flatMap(entity => {
        if (entity.name !== 'decider-combinator') {
            return [];
        }
        const tagged = entity.tags?.clock_generator;
        if (tagged !== undefined) {
            return tagged.drills !== undefined && tagged.drills.length > 0 ? [{ ids: tagged.drills, entity, lettered: true }] : [];
        }
        const header = DRILL_HEADER.exec(entity.player_description ?? '');
        return header ? [{ ids: header[1].split(', ').map(Number), entity, lettered: false }] : [];
    });
    // every drill with wake windows has a combinator. The descriptions say which drills share one; a clocked drill no
    // description names (were their wording to change) still gets a row of its own, so a build that clocks only drills
    // never reads as one that needs no clock
    const named = new Set(described.flatMap(drill => drill.ids));
    const unnamed = Object.entries(result.clock_windows).flatMap(([id, windows]) => {
        const drill = DRILL_ID.exec(id);
        return drill && windows.length > 0 && !named.has(Number(drill[1])) ? [[Number(drill[1])]] : [];
    });
    const drills = [...described.map(drill => drill.ids), ...unnamed];
    const wiring = ordered(result.schedule.inserter_combinators.map(combinator => combinator.inserter_ids));
    // each combinator's line is the first of its description: the schedule names the entity of an inserter's combinator
    const lines: Record<string, string> = {};
    const output_items_by_group: Record<string, ItemRef[]> = {};
    const keep = (kind: 'inserter' | 'drill', ids: number[], entity: BlueprintEntity | undefined) => {
        const description = entity?.player_description;
        if (description !== undefined && description !== '' && ids.length > 0) {
            const key = wiringRowKey(kind, ids);
            const line = firstLineOf(description);
            lines[key] = line;
            const outputs = entity?.control_behavior?.decider_conditions?.outputs ?? [];
            const items = new ItemSet();
            for (const { signal } of outputs) {
                if (signal.type !== 'item') continue;
                const item = wiringItemOf(signal);
                if (item !== null) items.add(item);
            }
            const named_items = new ItemSet(itemsInWiringLine(line));
            const output_items = [...items];
            if (output_items.some(item => !named_items.has(item))) output_items_by_group[key] = output_items;
        }
    };
    for (const combinator of result.schedule.inserter_combinators) {
        keep('inserter', combinator.inserter_ids, result.blueprint.entities.find(entity => entity.entity_number === combinator.entity_number));
    }
    for (const drill of described) {
        keep('drill', drill.ids, drill.entity);
    }
    // the letters are the generator's rule on the combinators it tagged: a drill row found by its words, or by its wake windows
    // alone, is of a clock from before the letters (or has no combinator), so it takes none and leaves the others as they are
    // and a row with no first line has none either: the generator names no combinator without one
    const hasLine = (kind: 'inserter' | 'drill', ids: number[]) => lines[wiringRowKey(kind, ids)] !== undefined;
    const given = combinatorLetters({
        inserters: wiring.filter(ids => hasLine('inserter', ids)),
        drills: described.filter(drill => drill.lettered && hasLine('drill', drill.ids)).map(drill => drill.ids),
    });
    return {
        book: result.modulo_blueprint !== undefined,
        wiring,
        drills: ordered(drills),
        lines,
        ...(Object.keys(output_items_by_group).length > 0 ? { outputItemsByGroup: output_items_by_group } : {}),
        letters: Object.fromEntries(given),
    };
}
