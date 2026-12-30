/** The record of one kind of entity, said once: the schema, the type and the way from and to a blueprint follow from it */
import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { COMMON_NEEDED, COMMON_STATED, RowNumberSchema, type CommonRecord } from "./common";
import { BlueprintRestSchema, optionalSchemas, schemasOf, type Fields, type StatedValues } from "./fields";
import { ItemRequestsSchema, ModulesSchema, type StoredItems } from "./items";
import type { FieldPath } from "./refusal";

/** What the circuits of a blueprint do at one entity. No record keeps them, only what they set. */
export interface Circuit {
    control_behavior: Readonly<Record<string, unknown>>;
    /** Whether a circuit wire is on the entity */
    wired: boolean;
    prototype: string;
}

type Schemas = Readonly<Record<string, z.ZodType>>;
/** With `module_inventory`, the number of the inventory that takes modules, the record has `modules` too */
interface ItemsOfKind { module_inventory?: number }

interface KindSpec<Kind extends string, Blueprint extends Fields, Items extends ItemsOfKind | undefined, CircuitSet, Stated extends Schemas> {
    kind: Kind;
    /** The types in the game data that are of this kind */
    types: readonly string[];
    /** The prototypes that are of this kind though the game data does not have them */
    names?: readonly string[];
    /** The game's own keys, each of which a blueprint can leave out */
    blueprint: Blueprint;
    /** Only for a kind whose key `items` counts */
    items?: Items;
    /** What a circuit sets on such an entity. `of` gives nothing where the circuit sets nothing. */
    circuit_set?: { schema: z.ZodType<CircuitSet>; of(circuit: Circuit): CircuitSet | undefined };
    /** What only the user states. A blueprint has no place for it. */
    stated: Stated;
}

export type RecordOf<Kind extends string, Blueprint extends Fields, Items, CircuitSet, Stated extends Schemas> =
    CommonRecord & { kind: Kind } & StatedValues<Blueprint>
    & (Items extends { module_inventory: number } ? StoredItems : Items extends ItemsOfKind ? Pick<StoredItems, "item_requests"> : unknown)
    & (unknown extends CircuitSet ? unknown : { circuit_set?: CircuitSet })
    & { [Key in keyof Stated]?: z.output<Stated[Key]> };

export interface RecordKind<Record extends CommonRecord = CommonRecord> {
    readonly kind: string;
    readonly types: readonly string[];
    readonly names: readonly string[];
    readonly blueprint: Fields;
    readonly items?: ItemsOfKind;
    readonly circuit_set?: { of(circuit: Circuit): unknown };
    readonly schema: z.ZodType<Record>;
    /** Two fields that contradict each other, each right on its own. A method, so that a kind fits where any kind is taken. */
    problemOf?(record: Record): { path: FieldPath; reason: string } | undefined;
}

export type RecordOfKind<Of extends RecordKind> = z.output<Of["schema"]>;

export function recordKind<const Kind extends string, const Blueprint extends Fields, const Stated extends Schemas, const Items extends ItemsOfKind | undefined = undefined, CircuitSet = unknown>(
    spec: KindSpec<Kind, Blueprint, Items, CircuitSet, Stated>,
    problemOf?: (record: RecordOf<Kind, Blueprint, Items, CircuitSet, Stated>) => { path: FieldPath; reason: string } | undefined,
): RecordKind<RecordOf<Kind, Blueprint, Items, CircuitSet, Stated>> {
    const { kind, types, names = [], blueprint, items, circuit_set, stated } = spec;
    const groups: Schemas[] = [
        { kind: z.literal(kind), prototype: z.string(), ...schemasOf(COMMON_NEEDED) },
        optionalSchemas({ ...schemasOf(COMMON_STATED), number: RowNumberSchema, blueprint_rest: BlueprintRestSchema }),
        optionalSchemas(schemasOf(blueprint)),
        optionalSchemas({ ...(items !== undefined && { item_requests: ItemRequestsSchema }), ...(items?.module_inventory !== undefined && { modules: ModulesSchema }) }),
        optionalSchemas({ ...(circuit_set !== undefined && { circuit_set: circuit_set.schema }) }),
        optionalSchemas(stated),
    ];
    const fields = groups.flatMap(group => Object.keys(group));
    const twice = fields.find((field, index) => fields.indexOf(field) !== index);
    if (twice !== undefined) throw new Error(`The record of ${kind} states ${twice} twice`);
    const schema = strictObject(Object.assign({}, ...groups)) as unknown as z.ZodType<RecordOf<Kind, Blueprint, Items, CircuitSet, Stated>>;
    return { kind, types, names, blueprint, items, circuit_set, schema, problemOf };
}
