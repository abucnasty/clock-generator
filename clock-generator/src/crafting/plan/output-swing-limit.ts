import type { Config } from "../../config";
import { userForcedTerminalSwingCount, type OutputSwingLimit } from "../generate/output-swing-pass";
import { readReply } from "./dispatch-counts";
import { currentRunBackend, requestOf } from "./run-backend";

export function outputSwingLimitOf(config: Config): OutputSwingLimit | undefined {
    if (config.output_lines === undefined || userForcedTerminalSwingCount(config)) return undefined;
    const backend = currentRunBackend();
    if (backend === undefined) return undefined;
    const { config_text } = requestOf(config, {});
    const answer = readReply(backend.core, JSON.stringify({ kind: "output_swing_limit", config: config_text, options: "{}" }));
    return answer.ok === true ? answer.bound ?? undefined : undefined;
}
