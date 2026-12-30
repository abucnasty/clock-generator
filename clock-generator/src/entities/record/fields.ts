/**
 * How a record says which of the game's keys it owns. A field gives the schema of the stored value, and it tells
 * src/blueprint-io/ where a key stands that the record does not own, so that the blueprint gets it back.
 */
import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { isRecord } from "./refusal";

/** What the blueprint had and the record does not own, by the game's keys. It is written back and never read. */
export type BlueprintRest = Readonly<Record<string, unknown>>;
export const BlueprintRestSchema = z.custom<BlueprintRest>(isRecord);

export interface ValueField<Value> { form: "value"; schema: z.ZodType<Value> }
/** An object of the game: without one of the `needed` keys it is not what the game writes */
export interface ObjectField<Value = unknown> { form: "object"; needed: Fields; stated: Fields; schema: z.ZodType<Value> }
export interface RowsField<Value> { form: "rows"; row: ObjectField; schema: z.ZodType<Value> }
export type Field<Value = unknown> = ValueField<Value> | ObjectField<Value> | RowsField<Value>;
export type Fields = Readonly<Record<string, Field>>;

export type FieldValue<Of extends Field> = z.output<Of["schema"]>;
export type NeededValues<Of extends Fields> = { [Key in keyof Of]: FieldValue<Of[Key]> };
export type StatedValues<Of extends Fields> = { [Key in keyof Of]?: FieldValue<Of[Key]> };
type ObjectValue<Needed extends Fields, Stated extends Fields> = NeededValues<Needed> & StatedValues<Stated> & { blueprint_rest?: BlueprintRest };

export const schemasOf = (fields: Fields): Record<string, z.ZodType> => Object.fromEntries(Object.entries(fields).map(([key, { schema }]) => [key, schema]));
export const optionalSchemas = (schemas: Readonly<Record<string, z.ZodType>>): Record<string, z.ZodType> =>
    Object.fromEntries(Object.entries(schemas).map(([key, schema]) => [key, schema.optional()]));

/** A value that is kept as it is. The schema only checks: no default and no transform, since a stated value differs from none. */
export const value = <Value>(schema: z.ZodType<Value>): ValueField<Value> => ({ form: "value", schema });

/** An object of the game. The keys that it does not own stay in it, in a `blueprint_rest` of its own. */
export function object<const Needed extends Fields, const Stated extends Fields>(needed: Needed, stated: Stated): ObjectField<ObjectValue<Needed, Stated>> {
    const schema = strictObject({ ...schemasOf(needed), ...optionalSchemas(schemasOf(stated)), blueprint_rest: BlueprintRestSchema.optional() });
    return { form: "object", needed, stated, schema: schema as unknown as z.ZodType<ObjectValue<Needed, Stated>> };
}

/** A list of such objects. Each row keeps what it does not own, so it can move or go with the row. */
export function rows<const Needed extends Fields, const Stated extends Fields>(needed: Needed, stated: Stated): RowsField<ObjectValue<Needed, Stated>[]> {
    const row = object(needed, stated);
    return { form: "rows", row, schema: z.array(row.schema) };
}
