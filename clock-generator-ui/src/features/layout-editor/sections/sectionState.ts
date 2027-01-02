import type { ItemRef, RecipeRef } from 'clock-generator/light';
import { countOf } from '@/utils/undoSnapshot';
import type { EditorEntity } from '../model/entities';
import type { BuildFacts, BuildSection } from '../model/facts';

export interface EntitySectionInfo {
    /** 1-based section number when the build has 2 or more sections; null otherwise */
    section_index: number | null;
    /** True while a section is chosen and this entity is left out of the clock */
    left_out: boolean;
    /** True while a section is chosen and this entity can be added to it with `addToSectionEdit` */
    can_add: boolean;
}

const SECTION_MEMBER_KINDS = new Set<EditorEntity['kind']>(['machine', 'drill', 'chest', 'inserter']);

function sameNumberSet(a: readonly number[], b: readonly number[]): boolean {
    if (a.length !== b.length) return false;
    const set = new Set(a);
    return b.every(value => set.has(value));
}

/** Stable option key for one product item + quality. */
export const productKeyOf = (item: ItemRef): string => `${item.name}:${item.quality}`;

/** The section whose entities equal the chosen ones, or null when the whole build or a partial selection is clocked */
export function matchingSectionOf(facts: Pick<BuildFacts, 'sections' | 'chosen'>): BuildSection | null {
    if (facts.chosen === null) return null;
    return facts.sections.find(section => sameNumberSet(section.entities, facts.chosen!.entities)) ?? null;
}

/**
 * Resolves what "Section to clock" displays: when a product choice is active or stored, uses the stored section entity
 * scope (so choosing a product inside Section 1 keeps Section 1 selected instead of showing "Part of the build", and
 * choosing a product on the whole build keeps Whole build selected).
 */
export function sectionScopeOf(
    facts: Pick<BuildFacts, 'sections' | 'chosen' | 'stored_product' | 'stored_section_entities'>,
): { kind: 'whole' } | { kind: 'section'; section: BuildSection } | { kind: 'partial'; entities: readonly number[] } {
    if (facts.stored_product != null) {
        if (facts.stored_section_entities == null) return { kind: 'whole' };
        const matched = facts.sections.find(section => sameNumberSet(section.entities, facts.stored_section_entities!));
        return matched !== undefined ? { kind: 'section', section: matched } : { kind: 'partial', entities: facts.stored_section_entities };
    }
    if (facts.chosen === null) return { kind: 'whole' };
    const matched = matchingSectionOf(facts);
    return matched !== null ? { kind: 'section', section: matched } : { kind: 'partial', entities: facts.chosen.entities };
}

/** Number of machines in a set of entity numbers, preferring `facts.groups` counts and falling back to entity kinds */
export function machineCountOf(facts: Pick<BuildFacts, 'groups'>, entity_numbers: readonly number[], entityOf: (n: number) => EditorEntity | null): number {
    const number_set = new Set(entity_numbers);
    let from_groups = 0;
    const counted = new Set<number>();
    for (const group of facts.groups) {
        if (group.entities.every(n => number_set.has(n))) {
            from_groups += group.machines;
            for (const n of group.entities) counted.add(n);
        }
    }
    let extra = 0;
    for (const n of entity_numbers) {
        if (!counted.has(n) && entityOf(n)?.kind === 'machine') extra++;
    }
    return from_groups + extra;
}

/** Total machines across all sections (or all groups when there is only one section) */
export function totalMachinesOf(facts: Pick<BuildFacts, 'sections' | 'groups'>): number {
    if (facts.groups.length > 0) return facts.groups.reduce((sum, group) => sum + group.machines, 0);
    return 0;
}

/** Entities in the same section(s) as the chosen selection that are not yet in `facts.chosen.entities` */
export function connectedOutsideOf(facts: Pick<BuildFacts, 'chosen' | 'groups' | 'stored_product'>): number[] {
    if (facts.chosen === null || facts.chosen.product !== undefined || facts.stored_product != null) return [];
    const chosen_set = new Set(facts.chosen.entities);
    const section_keys = new Set(facts.chosen.sections);
    const outside = new Set<number>();
    for (const group of facts.groups) {
        if (!section_keys.has(group.section)) continue;
        for (const entity_number of group.entities) {
            if (!chosen_set.has(entity_number)) outside.add(entity_number);
        }
    }
    return [...outside].sort((a, b) => a - b);
}

/** Precomputed lookup of section membership and left-out entities for the current render */
export interface SectionIndex {
    section_count: number;
    has_choice: boolean;
    left_out_keys: ReadonlySet<string>;
    infoOf: (entity: EditorEntity) => EntitySectionInfo;
}

const INDEX_CACHE = new WeakMap<readonly EditorEntity[], WeakMap<BuildFacts, SectionIndex>>();

export function sectionIndexOf(entities: readonly EditorEntity[], facts: BuildFacts): SectionIndex {
    let by_facts = INDEX_CACHE.get(entities);
    const cached = by_facts?.get(facts);
    if (cached !== undefined) return cached;
    const section_count = facts.sections.length;
    const section_of_entity = new Map<number, number>();
    if (section_count >= 2) {
        facts.sections.forEach((section, index) => {
            for (const entity_number of section.entities) section_of_entity.set(entity_number, index + 1);
        });
    }
    let result: SectionIndex;
    if (facts.chosen === null) {
        const empty = new Set<string>();
        result = {
            section_count,
            has_choice: false,
            left_out_keys: empty,
            infoOf: entity => ({ section_index: section_of_entity.get(entity.entity_number) ?? null, left_out: false, can_add: false }),
        };
    } else {
        const chosen_set = new Set(facts.chosen.entities);
        const unit_members = new Set(facts.groups.flatMap(group => group.entities));
        const lane_lines = new Set(facts.chosen.lanes.map(lane => lane.line));
        const active_entities = new Set<number>(chosen_set);
        for (const entity of entities) {
            if (entity.row !== null && entity.kind !== 'belt') active_entities.add(entity.entity_number);
        }
        const left_out_keys = new Set<string>();
        for (const entity of entities) {
            if (entity.kind === 'belt') {
                const used_by_row = entity.row !== null;
                const used_by_lane = !used_by_row && (facts.beltOf(entity)?.tiles.some(tile => lane_lines.has(tile)) ?? false);
                if (!used_by_row && !used_by_lane) left_out_keys.add(entity.key);
            } else if (entity.kind === 'beacon') {
                const reaches = facts.reaches.get(entity.entity_number) ?? [];
                if (!reaches.some(target => active_entities.has(target))) left_out_keys.add(entity.key);
            } else if (entity.kind !== 'other') {
                // Entities outside every unit (such as supply infinity chests and belt-feeding inserters) stay clocked when they have a row
                if (!active_entities.has(entity.entity_number)) left_out_keys.add(entity.key);
            }
        }
        result = {
            section_count,
            has_choice: true,
            left_out_keys,
            infoOf: entity => {
                const left_out = left_out_keys.has(entity.key);
                return {
                    section_index: section_of_entity.get(entity.entity_number) ?? null,
                    left_out,
                    can_add: facts.chosen!.product === undefined && facts.stored_product == null && left_out && SECTION_MEMBER_KINDS.has(entity.kind) && unit_members.has(entity.entity_number),
                };
            },
        };
    }
    if (by_facts === undefined) {
        by_facts = new WeakMap();
        INDEX_CACHE.set(entities, by_facts);
    }
    by_facts.set(facts, result);
    return result;
}

/** Label of one section option: "Section N: <count> machines, <recipes>" */
export function sectionOptionLabel(
    section: BuildSection,
    index: number,
    entityOf: (n: number) => EditorEntity | null,
    recipeLabel: (recipe: RecipeRef | ItemRef) => string,
): string {
    const machines = section.groups.reduce((sum, group) => sum + group.machines, 0);
    const seen_recipes = new Set<string>();
    const recipe_names: string[] = [];
    for (const entity_number of section.entities) {
        const entity = entityOf(entity_number);
        if (entity?.kind !== 'machine') continue;
        const recipe = entity.row?.recipe ?? entity.stated.recipe;
        if (recipe === undefined) continue;
        const key = `${recipe.name}:${recipe.quality}`;
        if (seen_recipes.has(key)) continue;
        seen_recipes.add(key);
        recipe_names.push(recipeLabel(recipe));
    }
    const base = `Section ${index + 1}: ${countOf(machines, 'machine', 'machines')}`;
    return recipe_names.length > 0 ? `${base}, ${recipe_names.join(', ')}` : base;
}

interface MachineGroupSummary {
    machines: number;
    recipe_set: string | null;
}

function recipeSetOf(entity_numbers: readonly number[], entityOf: (n: number) => EditorEntity | null): string | null {
    const names = new Set<string>();
    for (const n of entity_numbers) {
        const entity = entityOf(n);
        if (entity?.kind !== 'machine') continue;
        const recipe = entity.row?.recipe ?? entity.stated.recipe;
        if (recipe === undefined) return null;
        names.add(`${recipe.name}:${recipe.quality}`);
    }
    return names.size > 0 ? [...names].sort().join('|') : null;
}

/** Infers connected machine groups from active rows when the read omits `units` (single-section builds) */
function inferredGroups(entities: readonly EditorEntity[]): MachineGroupSummary[] {
    const machines = entities.filter(e => e.kind === 'machine' && e.row !== null && e.id !== null);
    if (machines.length < 2) return [];
    const nodes = new Set<string>();
    for (const m of machines) nodes.add(`machine:${m.id}`);
    for (const e of entities) {
        if (e.kind === 'chest' && e.row !== null && e.row.type !== 'infinity-chest') nodes.add(`chest:${e.id}`);
        if (e.kind === 'drill' && e.row !== null) nodes.add(`drill:${e.id}`);
    }
    const parent = new Map([...nodes].map(k => [k, k]));
    const find = (key: string) => {
        let root = key;
        while (parent.get(root) !== root) root = parent.get(root)!;
        return root;
    };
    const join = (a: string, b: string) => {
        if (nodes.has(a) && nodes.has(b)) parent.set(find(a), find(b));
    };
    for (const e of entities) {
        if (e.kind !== 'inserter' || e.row === null) continue;
        join(`${e.row.source.type}:${e.row.source.id}`, `${e.row.sink.type}:${e.row.sink.id}`);
    }
    const by_root = new Map<string, { order: number; entity_numbers: number[]; machines: number }>();
    for (const m of machines) {
        const root = find(`machine:${m.id}`);
        const prev = by_root.get(root);
        if (prev === undefined) by_root.set(root, { order: m.entity_number, entity_numbers: [m.entity_number], machines: 1 });
        else {
            prev.machines++;
            prev.entity_numbers.push(m.entity_number);
            if (m.entity_number < prev.order) prev.order = m.entity_number;
        }
    }
    const by_number = new Map(entities.map(e => [e.entity_number, e]));
    return [...by_root.values()]
        .sort((a, b) => a.order - b.order)
        .map(group => ({
            machines: group.machines,
            recipe_set: recipeSetOf(group.entity_numbers, n => by_number.get(n) ?? null),
        }));
}

function hintForGroups(groups: readonly MachineGroupSummary[]): string | null {
    if (groups.length < 2) return null;
    // Groups making different recipe sets are different products, not copies of each other
    const first_recipes = groups[0].recipe_set;
    if (groups.some(group => group.recipe_set !== first_recipes)) return null;
    const counts = groups.map(group => group.machines);
    const lead = counts[0];
    const last = counts.at(-1)!;
    if (counts.slice(0, -1).every(count => count === lead) && last < lead) {
        return `The last group is smaller (${countOf(last, 'machine', 'machines')} instead of ${lead}), so this build counts as 1 copy.`;
    }
    if (new Set(counts).size > 1) {
        return 'The groups are not all equal, so this build counts as 1 copy.';
    }
    return null;
}

/**
 * Explains why `copies` is 1 when a build (or its chosen groups) has unequal groups making the same recipe set.
 * Returns null when `copies` is not 1, recipes differ across groups, or all relevant groups have the same machine count.
 */
export function copiesCountHint(
    facts: Pick<BuildFacts, 'sections' | 'groups' | 'chosen'>,
    copies: number,
    entities?: readonly EditorEntity[],
): string | null {
    if (copies !== 1) return null;
    if (facts.groups.length === 0) {
        return entities === undefined ? null : hintForGroups(inferredGroups(entities));
    }
    const by_number = entities === undefined ? null : new Map(entities.map(e => [e.entity_number, e]));
    const summarize = (group: BuildFacts['groups'][number]): MachineGroupSummary => ({
        machines: group.machines,
        recipe_set: by_number === null ? null : recipeSetOf(group.entities, n => by_number.get(n) ?? null),
    });
    const relevant_sections = facts.chosen !== null
        ? (() => {
            const chosen_set = new Set(facts.chosen!.entities);
            return [facts.groups.filter(group => group.entities.some(n => chosen_set.has(n)))];
        })()
        : facts.sections.length >= 2
            ? facts.sections.map(section => section.groups)
            : [facts.groups];
    // Prefer the specific "smaller last group" wording if any section matches it
    for (const groups of relevant_sections) {
        const hint = hintForGroups(groups.map(summarize));
        if (hint !== null && hint.startsWith('The last group is smaller')) return hint;
    }
    for (const groups of relevant_sections) {
        const hint = hintForGroups(groups.map(summarize));
        if (hint !== null) return hint;
    }
    return null;
}

/** Short suffix appended to an entity's accessible name in the register when sections or exclusion apply */
export function sectionAccessibleSuffix(info: EntitySectionInfo): string {
    const parts: string[] = [];
    if (info.section_index !== null) parts.push(`Section ${info.section_index}`);
    if (info.left_out) parts.push('Left out');
    return parts.length > 0 ? `, ${parts.join(', ')}` : '';
}
