/**
 * Browser-compatible assertion utility.
 * A simple assertion function that works in both Node.js and browser environments.
 */

export class AssertionError extends Error {
    constructor(message?: string) {
        super(message ?? 'Assertion failed');
        this.name = 'AssertionError';
    }
}

/**
 * Assert that a condition is truthy.
 * @param condition - The condition to check
 * @param message - Optional error message
 */
function assert(condition: unknown, message?: string): asserts condition {
    if (!condition) {
        throw new AssertionError(message);
    }
}

export default assert;
