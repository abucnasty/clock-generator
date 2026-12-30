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

/** The parts of a raw blueprint that change; the import has read `entities`, and the lists after it are as the game writes them */
interface RawBlueprint {
    entities: { entity_number: number; name: string; control_behavior?: unknown }[];
    /** Each row `[entity, connector, entity, connector]` */
    wires?: number[][];
    stock_connections?: { stock: number; front?: number; back?: number }[];
    schedules?: { locomotives?: number[] }[];
}

/**
 * A blueprint as plain JSON without its circuits: no combinator, no circuit wire and no `control_behavior`. The entities of
 * `removed_entities` and what refers to them go too. All else stays as it is. The import must have read the blueprint.
 */
export function withoutCircuits(raw: unknown, removed_entities: readonly number[] = []): Record<string, unknown> {
    const blueprint = raw as RawBlueprint;
    const { wires, stock_connections, schedules } = blueprint;
    const left_out = new Set([...removed_entities, ...blueprint.entities.filter(isCombinator).map(entity => entity.entity_number)]);
    const isKept = (entity_number: number) => !left_out.has(entity_number);
    return {
        ...blueprint,
        entities: blueprint.entities.filter(entity => isKept(entity.entity_number)).map(({ control_behavior, ...entity }) => entity),
        // the import reads past a `wires` that is no list and a row that is no wire, so these can be anything
        ...(Array.isArray(wires) && {
            wires: wires.filter(wire => !Array.isArray(wire) || (!isCircuitWire(wire) && isKept(wire[0]) && isKept(wire[2]))),
        }),
        // the game writes a wagon that is coupled to nothing as a row with only its `stock`
        ...(stock_connections && { stock_connections: stock_connections.filter(({ stock }) => isKept(stock)).map(({ front, back, ...rest }) => ({
            ...rest, ...(front !== undefined && isKept(front) && { front }), ...(back !== undefined && isKept(back) && { back }),
        })) }),
        ...(schedules && { schedules: schedules.flatMap(schedule => {
            const locomotives = schedule.locomotives?.filter(isKept);
            return locomotives?.length === 0 ? [] : [{ ...schedule, ...(locomotives && { locomotives }) }];
        }) }),
    };
}

/** The blueprint to store for a pasted text and the import's answer for it: all else stays as pasted, entity numbers too */
export function storedBlueprint(text: string, { removed_entities }: Pick<ImportBuild, "removed_entities">): string {
    const file = decodeBlueprintFileBrowser(text.trim());
    const stored = withoutCircuits(file.blueprint, removed_entities);
    return encodeBlueprintFileBrowser({ ...file, blueprint: stored } as unknown as FactorioBlueprintFile);
}
