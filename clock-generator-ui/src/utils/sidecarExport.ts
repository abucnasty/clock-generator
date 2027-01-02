/**
 * What JSON pasted or opened as a file is: a build file (a configuration) when it states a `format`, or has the
 * `setpoint` or `target_output` of one made before there was a format, else an export of the Clock Generator Sidecar mod, which the site no longer reads.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export const isBuildFile = (value: unknown): value is Record<string, unknown> => isObject(value) && ('format' in value || 'setpoint' in value || 'target_output' in value);
