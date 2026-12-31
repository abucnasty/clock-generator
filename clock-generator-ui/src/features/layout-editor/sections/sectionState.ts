import type { ItemRef, LayoutEdit, RecipeRef } from 'clock-generator/light';
import { countOf } from '@/utils/undoSnapshot';
import type { EditorEntity } from '../model/entities';
import { chooseSectionEdit, type BuildFacts, type BuildSection } from '../model/facts';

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

/** The section whose entities equal the chosen ones, or null when the whole build or a partial selection is clocked */
export function matchingSectionOf(facts: Pick<BuildFacts, 'sections' | 'chosen'>): BuildSection | null {
    if (facts.chosen === null) return null;
    return facts.sections.find(section => sameNumberSet(section.entities, facts.chosen!.entities)) ?? null;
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
export function connectedOutsideOf(facts: Pick<BuildFacts, 'chosen' | 'groups'>): number[] {
    if (facts.chosen === null) return [];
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

/** Adds entities to the chosen section in one edit, clearing the section choice if it now covers every group */
export function addToSectionEdit(facts: Pick<BuildFacts, 'chosen' | 'groups'>, to_add: readonly number[]): LayoutEdit {
    if (facts.chosen === null) return chooseSectionEdit(null);
    const next = new Set([...facts.chosen.entities, ...to_add]);
    const covers_all = facts.groups.length > 0 && facts.groups.every(group => group.entities.some(n => next.has(n)));
    return chooseSectionEdit(covers_all ? null : {
        entities: [...next].sort((a, b) => a - b),
        ...(facts.chosen.product !== undefined && { product: facts.chosen.product }),
    });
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
        const lane_lines = new Set(facts.chosen.lanes.map(lane => lane.line));
        const left_out_keys = new Set<string>();
        for (const entity of entities) {
            if (entity.kind === 'belt') {
                const used_by_row = entity.row !== null;
                const used_by_lane = !used_by_row && (facts.beltOf(entity)?.tiles.some(tile => lane_lines.has(tile)) ?? false);
                if (!used_by_row && !used_by_lane) left_out_keys.add(entity.key);
            } else if (entity.kind === 'beacon') {
                const reaches = facts.reaches.get(entity.entity_number) ?? [];
                if (!reaches.some(target => chosen_set.has(target))) left_out_keys.add(entity.key);
            } else if (entity.kind !== 'other') {
                if (!chosen_set.has(entity.entity_number)) left_out_keys.add(entity.key);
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
                    can_add: left_out && SECTION_MEMBER_KINDS.has(entity.kind),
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

/**
 * Explains why `copies` is 1 when a build (or its chosen section) has groups of different machine counts.
 * Returns null when `copies` is not 1 or when all groups in each section have the same machine count.
 */
export function copiesCountHint(facts: Pick<BuildFacts, 'sections' | 'groups' | 'chosen'>, copies: number): string | null {
    if (copies !== 1) return null;
    const relevant_sections = facts.chosen !== null
        ? [facts.groups.filter(group => facts.chosen!.sections.includes(group.section))]
        : facts.sections.length >= 2
            ? facts.sections.map(section => section.groups)
            : [facts.groups];
    for (const groups of relevant_sections) {
        if (groups.length < 2) continue;
        const counts = groups.map(group => group.machines);
        const lead = counts[0];
        const last = counts.at(-1)!;
        if (counts.slice(0, -1).every(count => count === lead) && last < lead) {
            return `The last group is smaller (${countOf(last, 'machine', 'machines')} instead of ${lead}), so this build counts as 1 copy.`;
        }
    }
    for (const groups of relevant_sections) {
        if (groups.length < 2) continue;
        if (new Set(groups.map(group => group.machines)).size > 1) {
            return 'The groups are not all equal, so this build counts as 1 copy.';
        }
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
