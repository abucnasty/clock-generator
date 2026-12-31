import { sha256 } from "../../../common/sha256";

/** Object member order is not part of a config or a clock. Array order (including entity update order) is. */
export function canonicalVerificationJson(value: unknown): string {
    return JSON.stringify(value, (_key, entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry)
        ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry);
}

/** The SHA-256 of a value's canonical JSON, for a value that is too large to keep a second time only to compare it */
export function verificationDigest(value: unknown): string {
    return sha256(canonicalVerificationJson(value));
}

/** The signature of the same verified clock with the one-run deeper-search request in its config. */
export function deeperVerificationSignature(signature: string): string {
    if (!signature.startsWith("{")) return signature;
    const data = JSON.parse(signature) as { config?: { overrides?: Record<string, unknown> } };
    if (data.config === undefined) return signature;
    data.config.overrides = { ...data.config.overrides, search_for_fewer_wake_ups: true };
    return canonicalVerificationJson(data);
}
