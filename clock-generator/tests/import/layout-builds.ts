/** What the tests of a build saved as its blueprint and additions share: the import of a paste, the way through a saved text, and small blueprints */
import fs from "node:fs";
import path from "node:path";
import { encodeBlueprintFileBrowser } from "../../src/blueprints/serde-browser";
import type { FactorioData } from "../../src/data/factorio-data-types";
import { followRowNumbers } from "../../src/config/row-numbers";
import { importBlueprint, type ImportBuild, type ImportInputs, type ImportList } from "../../src/import";
import { layoutBuildOfPaste, type PasteChoices } from "../../src/layout-build/of-paste";
import { readLayoutBuild, type LayoutBuildRead } from "../../src/layout-build/read";
import type { LayoutBuild } from "../../src/layout-build/schema";

const ENGINE = path.resolve(__dirname, "../..");
export const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const { profile, template, bonuses } = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
export const RESEARCH: ImportInputs["research"] = { profile, template, bonuses };

export type Raw = Record<string, unknown>;
export type RawEntity = Raw & { entity_number: number; name: string };

export const encode = (blueprint: Raw): string => encodeBlueprintFileBrowser({ blueprint } as never);
export const at = (entity_number: number, name: string, x: number, y: number, more: Raw = {}): RawEntity => ({ entity_number, name, position: { x, y }, ...more });
/** Turbo belts going east from `x`, numbered from `first` */
export const belts = (first: number, count: number, x: number, y: number): RawEntity[] =>
    Array.from({ length: count }, (_, index) => at(first + index, "turbo-transport-belt", x + index, y, { direction: 4 }));
/** A legendary stack inserter that takes from the north and drops to the south */
export const arm = (entity_number: number, x: number, y: number, more: Raw = {}): RawEntity => at(entity_number, "stack-inserter", x, y, { quality: "legendary", ...more });
export const blueprintOf = (entities: readonly RawEntity[], more: Raw = {}): Raw => ({ item: "blueprint", version: 562954248388608, entities, ...more });

export function importOf(text: string, change: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...change }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

/** The import of a text once each question has an answer, with the inputs that gave it. It keeps the answers so far, as the page does, also those that are not asked now. */
export function settle(text: string, change: Partial<ImportInputs> = {}, known: ImportInputs["answers"] = {}): { build: ImportBuild; inputs: ImportInputs } {
    const answers = { ...known };
    for (let round = 0; round < 30; round++) {
        const inputs = { research: RESEARCH, answers, ...change };
        const build = importOf(text, inputs);
        const open = build.questions.filter(question => !(question.key in answers));
        if (open.length === 0) return { build, inputs };
        for (const { key, kind, candidates } of open) answers[key] = kind === "lane-export" ? "10" : candidates[0] ?? null;
    }
    throw new Error("questions did not settle");
}

/** The paste as it is saved */
export function saved(text: string, inputs: ImportInputs, build: ImportBuild, choices: Partial<PasteChoices> = {}): LayoutBuild {
    const layout_build = layoutBuildOfPaste(text, inputs, build, DATA, { items_per_second: 10, ...choices });
    if ("kind" in layout_build) throw new Error(layout_build.problem);
    return layout_build;
}

/** A build with this blueprint, by default with nothing added */
export const buildOf = (entities: readonly RawEntity[], change: Partial<LayoutBuild> = {}): LayoutBuild => ({
    format: 3, blueprint: blueprintOf(entities), setpoint: { item: null, items_per_second: 10, copies: 1 }, research: RESEARCH, ...change,
});

/** A build read from the text that it is stored as */
export function readStored(build: LayoutBuild): LayoutBuildRead {
    const outcome = readLayoutBuild(JSON.parse(JSON.stringify(build)), DATA);
    if (outcome.kind !== "read") throw new Error(JSON.stringify(outcome));
    return outcome;
}

/** What the page takes of an import */
export const takenOf = ({ machines, drills, inserters, belts, chests, suggested_target, output_lines, output_lines_item, research, questions, fluid_topology, copy_offset, selection }: ImportBuild) =>
    ({ machines, drills, inserters, belts, chests, suggested_target, output_lines, output_lines_item, research, questions, fluid_topology, copy_offset, selection });

/** Without the numbers that only name a belt or a drill to the user */
export const withoutLabels = (taken: unknown): unknown => JSON.parse(JSON.stringify(taken, (key, value) => key === "label" || key === "place" ? undefined : value));

/**
 * What the page takes of a read build, each row with the number that the paste gives the same entity, references included and
 * in the order of the read. `renumbered` are the lists where a number differs. It throws where the two have other rows.
 */
export function inPasteNumbers(read: ImportBuild, paste: ImportBuild): { taken: Partial<ReturnType<typeof takenOf>>; renumbered: ImportList[] } {
    const rows = ({ entities }: ImportBuild) => new Map(entities.flatMap(({ entity_number, row }) => row === undefined ? [] : [[`${row.list}:${entity_number}`, row] as const]));
    const [of_read, of_paste] = [rows(read), rows(paste)];
    const paste_number = new Map<string, number>(), read_number = new Map<string, number>();
    for (const [key, { list, id }] of of_read) {
        const other = of_paste.get(key)?.id;
        if (other === undefined || (paste_number.get(`${list}:${id}`) ?? other) !== other || (read_number.get(`${list}:${other}`) ?? id) !== id) throw new Error(`${key} has no row of its own in both`);
        paste_number.set(`${list}:${id}`, other);
        read_number.set(`${list}:${other}`, id);
    }
    if (of_read.size !== of_paste.size) throw new Error("the paste has more rows");
    const numberOf = (list: ImportList, id: number) => paste_number.get(`${list}:${id}`);
    const own = <Row extends { id?: number }>(list: ImportList, table: readonly Row[]): Row[] => table.map(row => ({ ...row, id: numberOf(list, row.id!) }));
    const { machines, drills, inserters, belts, chests, research, output_lines, fluid_topology, ...rest } = takenOf(read);
    const followed = followRowNumbers({
        machines: own("machines", machines), drills: { configs: own("drills", drills) }, inserters: own("inserters", inserters), belts: own("belts", belts), chests: own("chests", chests), research,
        ...(output_lines && { output_lines }), ...(fluid_topology && { fluid_topology }),
    }, numberOf);
    // the belts of a suggested rate, which are in no configuration, and those that the text of its limit names
    const { belt_limit, build_limit } = rest.suggested_target ?? {};
    const suggested_target = rest.suggested_target && { ...rest.suggested_target,
        ...(belt_limit && { belt_limit: {
            ...belt_limit, belt_id: numberOf("belts", belt_limit.belt_id)!, ...(belt_limit.lanes && { lanes: belt_limit.lanes.map(lane => ({ ...lane, belt: numberOf("belts", lane.belt)! })) }),
        } }),
        ...(build_limit && { build_limit: { ...build_limit, text: build_limit.text?.replace(/\bbelt (\d+)/g, (_, id) => `belt ${numberOf("belts", Number(id))}`) ?? null } }),
    };
    const renumbered = (["machines", "drills", "inserters", "belts", "chests"] as const).filter(list => [...paste_number].some(([key, id]) => key.startsWith(`${list}:`) && key !== `${list}:${id}`));
    return { taken: { ...rest, suggested_target, output_lines, ...followed, drills: followed.drills.configs } as Partial<ReturnType<typeof takenOf>>, renumbered };
}
