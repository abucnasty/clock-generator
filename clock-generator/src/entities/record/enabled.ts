import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import type { Circuit } from "./kind";

/** A circuit can stop the entity. With no wire the flag does nothing in the game. */
export const isStoppedByCircuit = ({ control_behavior, wired }: Circuit): boolean => wired && control_behavior.circuit_enabled === true;

/** The `circuit_set` of a kind where that is all a circuit does */
export const ENABLED_BY_CIRCUIT = {
    schema: strictObject({ enabled: z.literal(true) }),
    of: (circuit: Circuit) => isStoppedByCircuit(circuit) ? { enabled: true as const } : undefined,
};
