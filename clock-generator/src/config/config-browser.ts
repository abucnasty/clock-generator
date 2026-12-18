import { ZodError } from "zod";
import { Config, ConfigSchema } from "./schema";
import { ConfigValidationError } from "./errors";

// ============================================================================
// Types
// ============================================================================

/**
 * Result of a config parse operation that may fail.
 */
export type ConfigParseResult =
    | { success: true; config: Config }
    | { success: false; error: ConfigValidationError | Error };

// ============================================================================
// JSON Parsing Functions (Browser-Compatible)
// ============================================================================

/**
 * Parse a JSON object and validate it against the Config schema.
 * 
 * @param json_object - The configuration as a plain JavaScript object
 * @returns The validated Config object
 * @throws {ConfigValidationError} If the configuration is invalid
 * 
 * @example
 * ```typescript
 * const config = parseConfigFromObject({
 *   setpoint: {
 *     item: "electronic-circuit",
 *     items_per_second: 1.5,
 *     machines: 2
 *   },
 *   machines: [],
 *   inserters: [],
 *   belts: []
 * });
 * ```
 */
export function parseConfigFromObject(json_object: unknown): Config {
    try {
        return ConfigSchema.parse(json_object);
    } catch (error) {
        if (error instanceof ZodError) {
            throw new ConfigValidationError(error, json_object);
        }
        throw error;
    }
}

/**
 * Parse a JSON object and validate it, returning a result object instead of throwing.
 * 
 * @param json_object - The configuration as a plain JavaScript object
 * @returns A result object indicating success or failure
 */
export function parseConfigFromObjectSafe(json_object: unknown): ConfigParseResult {
    try {
        const config = parseConfigFromObject(json_object);
        return { success: true, config };
    } catch (error) {
        if (error instanceof ConfigValidationError) {
            return { success: false, error };
        }
        return {
            success: false,
            error: error instanceof Error ? error : new Error(String(error)),
        };
    }
}

/**
 * Parse a JSON string and validate it against the Config schema.
 * 
 * @param json_string - The configuration as a JSON string
 * @returns The validated Config object
 * @throws {ConfigValidationError} If the configuration is invalid
 * @throws {SyntaxError} If JSON parsing fails
 */
export function parseConfigFromJson(json_string: string): Config {
    const parsed = JSON.parse(json_string);
    return parseConfigFromObject(parsed);
}

/**
 * Parse a JSON string and validate it, returning a result object instead of throwing.
 * 
 * @param json_string - The configuration as a JSON string
 * @returns A result object indicating success or failure
 */
export function parseConfigFromJsonSafe(json_string: string): ConfigParseResult {
    try {
        const config = parseConfigFromJson(json_string);
        return { success: true, config };
    } catch (error) {
        if (error instanceof ConfigValidationError) {
            return { success: false, error };
        }
        return {
            success: false,
            error: error instanceof Error ? error : new Error(String(error)),
        };
    }
}
