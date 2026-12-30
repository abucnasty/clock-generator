/**
 * The format of a configuration: the root key `format`, written first by every writer of a configuration (the site's
 * saved builds, build files and share links, and the files of the repository). The engine does not read it: the schema
 * does not declare it, so a parsed configuration carries none. It is tested at the doors only, before the schema: the
 * command line's file reader (`loadConfigFromFile`) and the site's opened files, share links and saved builds. A
 * configuration without it was made before the format had a number and is no longer read. A later breaking change to
 * the configuration raises the number.
 */
export const CONFIG_FORMAT = 2;

/** Why a configuration is not read: made before this format (`old`), or by a newer version (`newer`) */
export type ConfigFormatProblem = "old" | "newer";

/** Null when `value` is a configuration of this format; else why it is not read. Only a whole number counts. */
export function configFormatProblem(value: unknown): ConfigFormatProblem | null {
    const format = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>).format : undefined;
    if (typeof format !== "number" || !Number.isInteger(format) || format < CONFIG_FORMAT) {
        return "old";
    }
    return format === CONFIG_FORMAT ? null : "newer";
}

/** `config` with `format` as its first key, as the writers save it */
export function withConfigFormat<T extends object>(config: T): T & { format: typeof CONFIG_FORMAT } {
    const { format: _format, ...rest } = config as T & { format?: unknown };
    return { format: CONFIG_FORMAT, ...rest } as T & { format: typeof CONFIG_FORMAT };
}

/** Why the command line does not read a file: as for a configuration, or a build of the Layout view (`layout`), or a `format` that no version writes (`wrong`) */
export type FileFormatProblem = ConfigFormatProblem | "layout" | "wrong";

const FORMAT_MESSAGES: Readonly<Record<FileFormatProblem, string>> = {
    old: "This configuration was made by a version of the clock generator before 0.34.0 and is no longer supported: "
        + "copy the build as a blueprint in Factorio and paste it on the site to make it again.",
    newer: "This configuration was made by a newer version of the clock generator: update the clock generator to open it.",
    layout: "This build was saved from the Layout view of the site, and the command line does not read this kind of build. "
        + "It reads a configuration, which has \"format\": 2.",
    wrong: "The field format of this build has a wrong value.",
};

/** The one line the command line gives for a configuration it does not read */
export function configFormatMessage(problem: FileFormatProblem): string {
    return FORMAT_MESSAGES[problem];
}

/** A configuration file refused at the door for its format */
export class ConfigFormatError extends Error {
    constructor(readonly problem: FileFormatProblem, file?: string) {
        super(file === undefined ? configFormatMessage(problem) : `${file}: ${configFormatMessage(problem)}`);
        this.name = "ConfigFormatError";
    }
}

/**
 * The period settings of the overrides that were retired with this format: "LCM Override" (`lcm`) and "Exclude from LCM"
 * (`ignored_lcm_ingredients`). The generator now chooses every window cycle itself. A configuration that states either,
 * with any value, is refused at every door with one message that names the setting as the site named it: it is never read
 * and never dropped without a word.
 */
export const RETIRED_PERIOD_SETTINGS = ["lcm", "ignored_lcm_ingredients"] as const;

export type RetiredPeriodSetting = typeof RETIRED_PERIOD_SETTINGS[number];

/** Each retired setting by the name the site gave it */
const RETIRED_PERIOD_SETTING_NAMES: Readonly<Record<RetiredPeriodSetting, string>> = {
    lcm: "LCM Override",
    ignored_lcm_ingredients: "Exclude from LCM",
};

/** "This build uses the LCM Override setting, which this version removed.": each setting named once, by its name on the site */
export function retiredPeriodSettingsSentence(keys: readonly RetiredPeriodSetting[]): string {
    const names = keys.map(key => RETIRED_PERIOD_SETTING_NAMES[key]);
    return `This build uses the ${names.join(" and ")} setting${names.length === 1 ? "" : "s"}, which this version removed.`;
}

/** The message of a file, or of text read as one, that states a retired setting: the sentence, then what to do */
export function retiredPeriodSettingMessage(keys: readonly RetiredPeriodSetting[]): string {
    return `${retiredPeriodSettingsSentence(keys)} Remove ${keys.length === 1 ? "it" : "them"} from the file to load the build.`;
}

/** The retired period settings `overrides` states (its raw keys, before any schema), in their order */
export function retiredPeriodSettingsIn(overrides: unknown): RetiredPeriodSetting[] {
    if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) return [];
    return RETIRED_PERIOD_SETTINGS.filter(key => key in overrides);
}

/** The retired period settings a configuration states, in their order */
export function retiredPeriodSettingsOf(config: unknown): RetiredPeriodSetting[] {
    return retiredPeriodSettingsIn(typeof config === "object" && config !== null ? (config as Record<string, unknown>).overrides : undefined);
}

/** The file's message for a configuration that states a retired period setting; null when it states none */
export function retiredPeriodSettingsProblem(config: unknown): string | null {
    const retired = retiredPeriodSettingsOf(config);
    return retired.length === 0 ? null : retiredPeriodSettingMessage(retired);
}
