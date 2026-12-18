import { COPIES, SHAPES, streamTicks, TICKS } from "./cases";
import { AUDIT_TICKS, PCK_COPIES, PCK_TICKS } from "./pck-cases";

export function joinRun(env: NodeJS.ProcessEnv) {
    const suite = env.JOIN_SUITE ?? "legacy";
    const audit_only = env.JOIN_AUDIT_ONLY === "1";
    const belt_stack_size_bonus = suite === "pck-stack1" ? 0 : 3;
    if (suite !== "legacy" && suite !== "pck-stack4" && suite !== "pck-stack1") throw new Error("Unknown JOIN_SUITE");
    if (suite === "legacy" && audit_only) throw new Error("JOIN_AUDIT_ONLY requires a Piece 6 suite");
    const pck = suite !== "legacy";
    const available = pck ? PCK_COPIES.filter(copy => copy.belt_stack_size_bonus === belt_stack_size_bonus) : COPIES;
    const wanted = env.JOIN_COPIES?.trim() ? env.JOIN_COPIES.split(",").map(name => name.trim()) : undefined;
    if (wanted?.some(name => !available.some(copy => copy.name === name))) throw new Error("Unknown JOIN_COPIES entry for this suite");
    const copies = available.filter(copy => !wanted || wanted.includes(copy.name));
    const ticks = audit_only ? AUDIT_TICKS[belt_stack_size_bonus] : pck ? PCK_TICKS : TICKS;
    const probe = {
        ticks,
        ...(pck && { belt_stack_size_bonus }),
        copies: copies.map(copy => {
            const streams = copy.streams.map(s => ({ line: s.line, spot: s.spot, ticks: streamTicks(s) }));
            if ("entities" in copy) return {
                name: copy.name, entities: copy.entities, streams, inserters: copy.inserters, ticks: Math.min(copy.ticks, ticks),
            };
            return { name: copy.name, entities: SHAPES[copy.shape], priority: copy.priority, hands: copy.hands, ends: copy.ends, streams };
        }),
    };
    return { pck, auditOnly: audit_only, beltStackSizeBonus: belt_stack_size_bonus, ticks, copies, probe };
}
