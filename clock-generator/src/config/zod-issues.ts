import { z } from "zod";

/**
 * What zod says of a config with an error is text for the user, so it stays the same from one version of zod to the next.
 * This file holds what zod itself says otherwise. Every strict object of a config is made with `strictObject` below.
 */

const strict_object_class = z.core.$constructor<z.ZodObject>("ConfigStrictObject", (inst, def) => {
    z.ZodObject.init(inst, def);
    const parse = inst._zod.parse;
    inst._zod.parse = (payload, context) => {
        const result = parse(payload, context);
        // zod marks an unknown key as an issue that the checks can go on after; without the mark it stops them
        for (const issue of payload.issues as { code?: string; continue?: boolean }[]) {
            if (issue.code === "unrecognized_keys") issue.continue = undefined;
        }
        return result;
    };
});


/**
 * `z.strictObject`, with an unknown key as an error that ends the check: the refinements of the object and of the objects
 * around it do not run, so the user reads of the key and not of what follows from it. A union with such an option says
 * "Invalid input", as for any other error in its options.
 */
export function strictObject<Shape extends z.core.$ZodLooseShape>(shape: Shape): z.ZodObject<z.core.util.Writeable<Shape>, z.core.$strict> {
    return new strict_object_class({ type: "object", shape, catchall: z.never() }) as unknown as z.ZodObject<z.core.util.Writeable<Shape>, z.core.$strict>;
}


const one_form_class = z.core.$constructor<z.ZodUnion>("ConfigOneForm", (inst, def) => {
    z.ZodUnion.init(inst, def);
    const { keys, message } = (def as unknown as { one_form: { keys: readonly string[]; message: string } }).one_form;
    const options = def.options as readonly z.ZodType[];
    inst._zod.parse = (payload, context) => {
        const input = payload.value;
        // what is not an object gets the words of the first form
        if (typeof input !== "object" || input === null || Array.isArray(input)) return options[0]._zod.run(payload, context);
        const stated = keys.flatMap((key, index) => key in input ? [index] : []);
        if (stated.length === 1) return options[stated[0]]._zod.run(payload, context);
        payload.issues.push({ code: "custom", message, input, inst });
        return payload;
    };
});


/**
 * A union of strict objects that each have a key of their own, `keys[i]` of `options[i]`: an object is read as the form whose key it
 * states, so it gets that form's words as a lone object would, where `z.union` says "Invalid input". With none or several of the keys it
 * gets `message`. In JSON Schema it is the union of the forms.
 */
export function oneFormByKey<Options extends readonly [z.ZodType, ...z.ZodType[]]>(keys: { [K in keyof Options]: string }, options: Options, message: string): z.ZodUnion<Options> {
    return new one_form_class({ type: "union", options, one_form: { keys, message } } as unknown as z.core.$ZodUnionDef) as unknown as z.ZodUnion<Options>;
}


/** Two values of one kind, as `z.tuple`: a list of another length is said as such, and a list of one as a second value that is missing */
export function pairOf<Value extends z.ZodType>(value: Value) {
    return z.preprocess((input, context) => {
        if (!Array.isArray(input) || input.length === 2) return input;
        if (input.length === 1) return [input[0], undefined];
        context.addIssue(input.length > 2 ? { code: "too_big", maximum: 2, origin: "array", input } : { code: "too_small", minimum: 2, origin: "array", input });
        return z.NEVER;
    }, z.tuple([value, value]));
}


function textOf(issue: z.core.$ZodRawIssue): string | undefined {
    // errors.ts reads these two fields of the issue as well, so they change on the issue and not in the text alone
    const fields = issue as { inclusive?: boolean; received?: string };
    if (issue.code === "invalid_union") {
        // a `type`, `kind`, `mode` or `status` that no option has comes with the values it can have, any other union without them.
        // The page finds the list by these words, to leave the values as they are (nameIdsInText in clock-generator-ui)
        const { options: allowed } = issue as { options?: unknown[] };
        return allowed?.length ? `Expected one of: ${allowed.map(String).join(", ")}` : "Invalid input";
    }
    if (issue.code === "invalid_type" && (issue.input === Infinity || issue.input === -Infinity)) {
        if (fields.received !== undefined) fields.received = "Infinity";
        return `Invalid input: expected ${issue.expected}, received number`;
    }
    // a whole number past the ones JavaScript holds exactly: the limit is said as one that is not reached ("<", not "<=")
    if (issue.code === "too_big" && issue.maximum === Number.MAX_SAFE_INTEGER
        || issue.code === "too_small" && issue.minimum === Number.MIN_SAFE_INTEGER) delete fields.inclusive;
    return undefined;
}

// a text that a schema states itself comes before these, and zod's own after them
z.config({ customError: textOf });
