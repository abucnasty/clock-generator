import { z } from "zod";
import { oneFormByKey, strictObject } from "./zod-issues";

/**
 * The tile that an output inserter of `output_belt` drops onto where it is not a straight belt beside the inserter (output-belt.ts): an
 * underground entrance or exit, a belt curve, or a straight belt in line with the inserter. Its spot on the tile is `dropSpotOn`
 * (entities/belt/join/join-rules.ts).
 */

const UndergroundDropTileSchema = strictObject({
    underground: z.enum(["entrance", "exit"]).describe("The underground belt entity the output inserter drops onto: entrance or exit."),
    inserter: z.enum(["beside", "upstream", "downstream"]).describe("Where the output inserter stands: beside the entity, or in line with the belt, "
        + "upstream or downstream of it."),
    tunnel_tiles: z.number().int().nonnegative().optional().describe("The tiles between the underground entrance and its exit, 0 where they stand next to each other. "
        + "With 2 tiles or more, a hand that drops from beside or from upstream onto an empty lane puts its first four stacks down after 0, 1, 3 and 5 ticks. "
        + "With fewer tiles, or without this value, the ticks are 0, 1, 2 and 4."),
});

/** A belt curve as the drop tile, the form that a side belt takes too */
export const CurveDropTileSchema = strictObject({
    curve: z.enum(["left", "right"]).describe("The output inserter drops onto a belt curve that turns left or right in the direction of travel. "
        + "The curve is the drop tile itself: do not count it in `left_curves` or `right_curves`."),
});

const InLineDropTileSchema = strictObject({
    belt: z.literal("straight").describe("The output inserter stands in line with a straight belt. Beside a straight belt, leave out `drop_tile`."),
    inserter: z.enum(["upstream", "downstream"]).describe("Where the output inserter stands: upstream or downstream of the belt."),
});

/** The drop tile of a point: read as the form whose key it states, so that each form keeps the words of its own fields */
export const DropTileSchema = oneFormByKey(["underground", "curve", "belt"], [UndergroundDropTileSchema, CurveDropTileSchema, InLineDropTileSchema],
    "State one of `underground`, `curve` and `belt` in `drop_tile`.");

/** The underground end, belt curve or straight belt in line that an output inserter drops onto, and where the inserter stands */
export type DropTile = z.infer<typeof DropTileSchema>;
export type CurveDropTile = z.infer<typeof CurveDropTileSchema>;
