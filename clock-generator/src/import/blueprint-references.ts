/** What refers to the entities of a raw blueprint, once some of them are gone. This file loads nothing. */

/** The import reads past these lists, so what is not as the game writes it stays */
interface RawReferences {
    /** Each row `[entity, connector, entity, connector]` */
    wires?: unknown;
    /** Each row `{ stock, front?, back? }` */
    stock_connections?: unknown;
    /** Each row can have `locomotives`, a list of entity numbers */
    schedules?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The wires, wagon couplings and schedules of a blueprint without the entities that are not kept. A list that it does not have is not in the result. */
export function keptReferences({ wires, stock_connections, schedules }: RawReferences, isKept: (entity_number: unknown) => boolean): { wires?: unknown[]; stock_connections?: unknown[]; schedules?: unknown[] } {
    return {
        ...(Array.isArray(wires) && { wires: wires.filter(wire => !Array.isArray(wire) || (isKept(wire[0]) && isKept(wire[2]))) }),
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
