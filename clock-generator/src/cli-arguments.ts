/** The first explicit --name=value option in the supplied argv, preserving an empty value. */
export function argValue(argv: readonly string[], name: string): string | undefined {
    return argv.find(arg => arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
}
