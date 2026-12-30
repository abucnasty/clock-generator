/**
 * The blueprint string a build keeps of its paste: the pasted blueprint without its circuits and without the entities
 * that the import took out. It works on the raw blueprint, since the decoder drops fields.
 */
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { isCircuitWire } from "./decode";
import type { ImportBuild } from "./outcome";

const COMBINATORS: ReadonlySet<string> = new Set(["arithmetic-combinator", "decider-combinator", "constant-combinator", "selector-combinator"]);

export const isCombinator = ({ name }: { name: string }): boolean => COMBINATORS.has(name);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The parts of a raw blueprint that change. The import has read `entities`. It reads past the lists after it, so what is not as the game writes it stays. */
interface RawBlueprint {
    entities: { entity_number: number; name: string; control_behavior?: unknown }[];
    /** Each row `[entity, connector, entity, connector]` */
    wires?: unknown;
    /** Each row `{ stock, front?, back? }` */
    stock_connections?: unknown;
    /** Each row can have `locomotives`, a list of entity numbers */
    schedules?: unknown;
}

/**
 * A blueprint as plain JSON without its circuits: no combinator, no circuit wire and no `control_behavior`. The entities of
 * `removed_entities` and what refers to them go too. All else stays as it is. The import must have read the blueprint.
 */
export function withoutCircuits(raw: unknown, removed_entities: readonly number[] = []): Record<string, unknown> {
    const blueprint = raw as RawBlueprint;
    const { wires, stock_connections, schedules } = blueprint;
    const left_out = new Set([...removed_entities, ...blueprint.entities.filter(isCombinator).map(entity => entity.entity_number)]);
    const isKept = (entity_number: unknown) => !left_out.has(entity_number as number);
    return {
        ...blueprint,
        entities: blueprint.entities.filter(entity => isKept(entity.entity_number)).map(({ control_behavior, ...entity }) => entity),
        ...(Array.isArray(wires) && {
            wires: wires.filter(wire => !Array.isArray(wire) || (!isCircuitWire(wire) && isKept(wire[0]) && isKept(wire[2]))),
        }),
        // the game writes a wagon that is coupled to nothing as a row with only its `stock`
        ...(Array.isArray(stock_connections) && { stock_connections: stock_connections.filter(row => !isRecord(row) || isKept(row.stock)).map(row => {
            if (!isRecord(row)) return row;
            const { front, back, ...rest } = row;
            return { ...rest, ...(front !== undefined && isKept(front) && { front }), ...(back !== undefined && isKept(back) && { back }) };
        }) }),
        ...(Array.isArray(schedules) && { schedules: schedules.flatMap(schedule => {
            if (!isRecord(schedule) || !Array.isArray(schedule.locomotives)) return [schedule];
            const locomotives = schedule.locomotives.filter(isKept);
            return locomotives.length === 0 ? [] : [{ ...schedule, locomotives }];
        }) }),
    };
}

/** The blueprint to store for a pasted text and the import's answer for it: all else stays as pasted, entity numbers too */
export function storedBlueprint(text: string, { removed_entities }: Pick<ImportBuild, "removed_entities">): string {
    const file = decodeBlueprintFileBrowser(text.trim());
    const stored = withoutCircuits(file.blueprint, removed_entities);
    return encodeBlueprintFileBrowser({ ...file, blueprint: stored } as unknown as FactorioBlueprintFile);
}
