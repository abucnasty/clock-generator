import { isItemRef, itemRef, type ItemRef } from 'clock-generator/light';
import type { LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import type { EntityDetails, EntitySceneInput, PlacedEntity } from './layoutEntityScene';
import type { RoutePiece, SceneBox, SceneLine } from './layoutRouteScene';
import { entityKindOf, moduleSlotsOf } from './layoutSizes';

interface NamedItem { name?: string; quality?: string }
/** An entity as the game writes it into a blueprint: what the picture shows of it. A part that a mod wrote otherwise is not shown */
interface BlueprintEntity extends PlacedEntity {
    quality?: string;
    recipe?: string;
    recipe_quality?: string;
    items?: readonly { id?: NamedItem; items?: { in_inventory?: readonly { inventory?: number; stack?: number; count?: number }[] } }[];
    use_filters?: boolean;
    filters?: readonly NamedItem[];
    filter_mode?: string;
    infinity_settings?: { filters?: readonly NamedItem[] };
    override_stack_size?: number;
}

const itemOf = ({ name, quality }: NamedItem): ItemRef[] => typeof name === 'string' ? [itemRef(name, quality as ItemRef['quality'])] : [];
const listOf = <T>(value: readonly T[] | undefined): readonly T[] => Array.isArray(value) ? value : [];

/** The inventory of the module slots, as the game numbers it */
const MODULE_INVENTORY: Partial<Record<ReturnType<typeof entityKindOf>, number>> = { machine: 4, silo: 4, beacon: 1, drill: 2 };

/** The module slots of an entity in their order; none where it has no slot */
export function modulesOf({ name, items }: BlueprintEntity): SceneBox['modules'] {
    const slots = moduleSlotsOf(name), inventory = MODULE_INVENTORY[entityKindOf(name)];
    if (slots === 0) return undefined;
    const modules = Array.from({ length: slots }, (): ItemRef | null => null);
    for (const request of listOf(items)) {
        const [module] = itemOf(request.id ?? {});
        if (module !== undefined) for (const { inventory: at, stack = -1 } of listOf(request.items?.in_inventory)) if (at === inventory && stack >= 0 && stack < slots) modules[stack] = module;
    }
    return modules;
}

/** What the blueprint and its additions say of an entity, before anything is read of the build. `circuit_filters` stand in place of its own items: whether they are let through or kept out stays the blueprint's */
function ownDetailsOf(entity: BlueprintEntity, circuit_filters?: readonly ItemRef[]): EntityDetails {
    const { name, quality, recipe, recipe_quality, use_filters, filter_mode, override_stack_size } = entity;
    const kind = entityKindOf(name);
    if (kind === 'inserter') {
        const items = circuit_filters ?? (use_filters === true ? listOf(entity.filters).flatMap(itemOf) : []);
        return { ...(items.length > 0 && { filters: { items, ...(filter_mode === 'blacklist' && { excludes: true }) } }), ...(override_stack_size !== undefined && { hand: override_stack_size }) };
    }
    const [held] = kind === 'chest' ? listOf(entity.infinity_settings?.filters).flatMap(itemOf) : [];
    const modules = modulesOf(entity);
    return {
        ...(quality !== undefined && { quality }), ...(modules !== undefined && { modules }),
        ...(typeof recipe === 'string' ? { corner: { name: recipe, recipe: true, ...(recipe_quality !== undefined && { quality: recipe_quality }) } } : held !== undefined && { corner: { ...held, recipe: false } }),
    };
}

/** Beside the speed and the productivity, what the user sets over a value that is calculated; a recipe or an ore answers a question */
const OTHER_OVERRIDES = ['energy_consumption_bonus', 'speed_bonus', 'enable_control'] as const;

interface BuildPictureInput {
    build: LayoutBuild;
    /** The last read of it: null before the first, and an older one while an edit is being read */
    read: LayoutBuildRead | null;
    /** Items per second of the product of each machine, by entity number */
    rates?: ReadonlyMap<number, NonNullable<SceneBox['rate']>>;
}

/**
 * What `entitySceneOf` draws of a layout build: its entities from the blueprint, so that an edit shows at once, and what the
 * last read says of each: numbers, recipes, speeds, the reach of the beacons, the belts and what can be on their lanes.
 */
export function entitySceneInputOf({ build, read, rates }: BuildPictureInput): Required<EntitySceneInput> {
    const entities = (build.blueprint.entities ?? []) as unknown as BlueprintEntity[];
    const details = new Map(entities.map(entity => [entity.entity_number, ownDetailsOf(entity, build.additions?.entities?.[entity.entity_number]?.filters)]));
    const add = (entity_number: number, more: EntityDetails) => {
        const known = details.get(entity_number);
        if (known !== undefined) details.set(entity_number, { ...known, ...more });
    };
    for (const [entity_number, rate] of rates ?? []) add(entity_number, { rate });
    const numbers = read?.numbers ?? build.numbers;
    for (const table of [numbers?.machines, numbers?.drills, numbers?.inserters, numbers?.chests, numbers?.belts]) {
        for (const [entity_number, number] of Object.entries(table ?? {})) add(Number(entity_number), { number });
    }
    if (read === null) return { entities, details, pieces: new Map(), lines: [] };

    const rowsById = <Row extends { id?: number }>(rows: readonly Row[]) => new Map(rows.map(row => [row.id, row]));
    const machines = rowsById(read.build.machines), drills = rowsById(read.build.drills), inserters = rowsById(read.build.inserters), belts = rowsById(read.build.belts);
    for (const { entity_number, row } of read.build.entities) {
        if (row?.list === 'machines') {
            const machine = machines.get(row.id);
            const made = machine?.recipe;
            if (machine !== undefined) add(entity_number, { speed: machine.crafting_speed, productivity: machine.productivity, ...(made && { corner: { ...(isItemRef(made) ? made : { name: String(made) }), recipe: true } }) });
        } else if (row?.list === 'drills') {
            const ore = drills.get(row.id)?.mined_item_name;
            if (ore) add(entity_number, { corner: { ...ore, recipe: false } });
        } else if (row?.list === 'inserters') {
            const hand = inserters.get(row.id)?.stack_size;
            if (hand !== undefined) add(entity_number, { hand });
        }
    }
    for (const [entity_number, { crafting_speed: speed, productivity, ...others }] of Object.entries(build.additions?.entities ?? {})) {
        const overridden = [...(speed === undefined ? [] : ['speed' as const]), ...(productivity === undefined ? [] : ['productivity' as const]), ...(OTHER_OVERRIDES.some(field => others[field] !== undefined) ? ['other' as const] : [])];
        if (overridden.length > 0) add(Number(entity_number), { overridden, ...(speed !== undefined && { speed }), ...(productivity !== undefined && { productivity }) });
    }
    for (const { entity_number, reaches } of read.beacons) add(entity_number, { reaches });
    for (const { entity_number, lanes } of read.belt_tiles) add(entity_number, { lanes });

    const pieces = new Map((read.build.layout.route_pieces ?? []).map((piece): [number, RoutePiece] => [piece.entity_number, piece]));
    const lines = read.build.layout.lines.map(({ first, place, belt, lane_lines }): SceneLine => {
        const lanes = belt === null ? undefined : belts.get(belt)?.lanes;
        const stackOf = (lane: 1 | 2) => lanes?.[(lane_lines ?? [1, 2]).indexOf(lane)]?.stack_size ?? null;
        return { first, place: read.numbers.belts[first] ?? place, ...(lanes !== undefined && { stacks: [stackOf(1), stackOf(2)] as const }) };
    });
    return { entities, details, pieces, lines };
}
