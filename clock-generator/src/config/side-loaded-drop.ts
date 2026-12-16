import type { Logger } from "../common/logger";
import type { Config } from "./schema";
import { UNMAPPED_SIDE_LOAD_ADVICE, UNMAPPED_SIDE_LOAD_TITLE } from "./output-line-advisories";
import { buildToNameOf } from "../crafting/build-names";
import { capitalized, inserterNameInText, NO_BUILD, theName, type BuildToName } from "../crafting/entity-name";

/** An inserter whose drop the Sidecar marked as side-loading onto a belt that is fed from behind */
export interface SideLoadedDrop {
    inserter_id: number;
    /** The belt tiles from the drop tile to the belt its stream side-loads onto */
    tiles: number;
    unmapped?: true;
}

export const SIDE_LOADED_DROP_TITLE = "Known limit: a drop onto a belt that side-loads onto another";

export const SIDE_LOADED_DROP_ADVICE = "The clock may make less in the game than shown here, most of all when these inserters are "
    + "switched on at the same time as others that drop onto the belt. Give each of these drops a belt of its own, or check the clock "
    + "in the game.";

/** The marked drops without a mapped side load, once per inserter. */
export function sideLoadedDrops(config: Config): SideLoadedDrop[] {
    const unmapped = new Set(config.output_lines?.fallbacks.filter(row => row.cause === "unmapped-drop").map(row => row.inserter));
    return config.inserters.flatMap((inserter, index) => {
        const id = inserter.id ?? index + 1;
        if (inserter.sink.type !== "belt" || inserter.sink.drop_capture === undefined) return [];
        if (config.output_lines !== undefined && !unmapped.has(id)) return [];
        return [{ inserter_id: id, tiles: inserter.sink.drop_capture.tiles, ...(unmapped.has(id) && { unmapped: true as const }) }];
    });
}

/** "The inserter that drops lithium plate drops onto a 3 tile belt buffer ...": by its items, with its number where `numbered` (a note of the form) */
export function describeSideLoadedDrop(drop: SideLoadedDrop, names: { build: BuildToName; numbered: boolean } = { build: NO_BUILD, numbered: false }): string {
    return `${capitalized(theName(inserterNameInText(drop.inserter_id, names.build, { numbered: names.numbered })))} drops onto a ${drop.tiles} tile belt buffer that side-loads onto another belt.`;
}

/** What the result says about the marked drops: one sentence for each, then the advice; null when there are none */
export function sideLoadedDropNote(drops: readonly SideLoadedDrop[], build: BuildToName = NO_BUILD): string | null {
    if (drops.length === 0) {
        return null;
    }
    const detail = drops.map(drop => describeSideLoadedDrop(drop, { build, numbered: true })).join(" ");
    return drops[0].unmapped ? `${UNMAPPED_SIDE_LOAD_TITLE}. ${detail} ${UNMAPPED_SIDE_LOAD_ADVICE}` : `${detail} ${SIDE_LOADED_DROP_ADVICE}`;
}

/** The note for a config, the same in the log and in the live editor; null when no drop is marked */
export function sideLoadedDropWarning(config: Config): string | null {
    const drops = sideLoadedDrops(config);
    return sideLoadedDropNote(drops, drops.length === 0 ? NO_BUILD : buildToNameOf(config));
}

/** Logs the note once for a generation whose config has marked drops. It changes nothing in the clock. */
export function warnSideLoadedDrops(config: Config, logger: Logger): void {
    const note = sideLoadedDropWarning(config);
    if (note !== null) {
        logger.warn(note);
    }
}
