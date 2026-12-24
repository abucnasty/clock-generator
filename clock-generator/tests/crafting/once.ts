/**
 * Runs `make` at the first call and gives that result, or that error, at every call. Tests that read one generation share it this way:
 * whichever test asks first makes it, so each can run alone, and a generation that fails fails every test that reads it. (Vitest
 * reports the tests of a failed `beforeAll` as skipped; with `beforeEach(once(...))` they fail.) No test may change what it gets.
 */
export function once<T>(make: () => T): () => T {
    let made: { value: T } | { error: unknown } | undefined;
    return () => {
        if (made === undefined) {
            try {
                made = { value: make() };
            } catch (error) {
                made = { error };
            }
        }
        if ("error" in made) throw made.error;
        return made.value;
    };
}
