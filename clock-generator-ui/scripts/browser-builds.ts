import type { LayoutBuild } from 'clock-generator/browser';

const NO_RESEARCH: LayoutBuild['research'] = {
    profile: 'No research',
    template: 'no-research',
    bonuses: {
        mining_drill_productivity_bonus: 0,
        inserter_stack_size_bonus: 0,
        bulk_inserter_capacity_bonus: 0,
        belt_stack_size_bonus: 0,
        recipes: {},
    },
};

const SCRAP_RESEARCH: LayoutBuild['research'] = {
    profile: 'All research',
    template: 'all-finite-research',
    bonuses: {
        mining_drill_productivity_bonus: 20,
        inserter_stack_size_bonus: 3,
        bulk_inserter_capacity_bonus: 11,
        belt_stack_size_bonus: 3,
        recipes: {
            'scrap-recycling': { productivity_bonus: 300 },
        },
    },
};

/**
 * Small burner steel-furnace Layout build (built with factorio-draftsman, verified with readLayoutBuild):
 * one steel furnace at (1, 1) smelting iron-plate at 0.3/s, fed iron-ore from belt 1 (north, infinite lane 1),
 * coal from belt 2 (south, infinite lane 1), and outputting iron-plate onto belt 3 (east) via inserters 1..3.
 */
export const FURNACE_LAYOUT_BUILD: LayoutBuild = {
    format: '3.0',
    setpoint: {
        item: { name: 'iron-plate', quality: 'normal' },
        items_per_second: 0.3,
        copies: 1,
    },
    research: NO_RESEARCH,
    blueprint_version: 562954250223616,
    blueprint_rest: { item: 'blueprint' },
    entities: [
        {
            entity_number: 1,
            kind: 'machine',
            prototype: 'steel-furnace',
            position: { x: 1, y: 1 },
            number: 1,
            recipe: 'iron-plate',
            recipe_quality: 'normal',
        },
        {
            entity_number: 2,
            kind: 'belt',
            prototype: 'transport-belt',
            position: { x: -0.5, y: -1.5 },
            direction: 4,
            number: 1,
            lanes: {
                1: { item: { name: 'iron-ore', quality: 'normal' }, lane_end: 'infinite' },
                2: { item: null },
            },
        },
        {
            entity_number: 3,
            kind: 'belt',
            prototype: 'transport-belt',
            position: { x: -0.5, y: 3.5 },
            direction: 4,
            number: 2,
            lanes: {
                1: { item: { name: 'coal', quality: 'normal' }, lane_end: 'infinite' },
                2: { item: null },
            },
        },
        { entity_number: 4, kind: 'belt', prototype: 'transport-belt', position: { x: 0.5, y: -1.5 }, direction: 4, number: 1 },
        { entity_number: 5, kind: 'belt', prototype: 'transport-belt', position: { x: 0.5, y: 3.5 }, direction: 4, number: 2 },
        { entity_number: 6, kind: 'belt', prototype: 'transport-belt', position: { x: 1.5, y: -1.5 }, direction: 4, number: 1 },
        { entity_number: 7, kind: 'belt', prototype: 'transport-belt', position: { x: 1.5, y: 3.5 }, direction: 4, number: 2 },
        { entity_number: 8, kind: 'belt', prototype: 'transport-belt', position: { x: 2.5, y: -1.5 }, direction: 4, number: 1 },
        { entity_number: 9, kind: 'belt', prototype: 'transport-belt', position: { x: 2.5, y: 3.5 }, direction: 4, number: 2 },
        { entity_number: 10, kind: 'belt', prototype: 'transport-belt', position: { x: 3.5, y: -0.5 }, direction: 8, number: 3 },
        { entity_number: 11, kind: 'belt', prototype: 'transport-belt', position: { x: 3.5, y: 0.5 }, direction: 8, number: 3 },
        { entity_number: 12, kind: 'belt', prototype: 'transport-belt', position: { x: 3.5, y: 1.5 }, direction: 8, number: 3 },
        { entity_number: 13, kind: 'belt', prototype: 'transport-belt', position: { x: 3.5, y: 2.5 }, direction: 8, number: 3 },
        { entity_number: 14, kind: 'inserter', prototype: 'inserter', position: { x: 0.5, y: -0.5 }, number: 1 },
        { entity_number: 15, kind: 'inserter', prototype: 'inserter', position: { x: 2.5, y: 0.5 }, direction: 12, number: 2 },
        { entity_number: 16, kind: 'inserter', prototype: 'inserter', position: { x: 0.5, y: 2.5 }, direction: 8, number: 3 },
    ],
};

/** The same furnace Layout build with an unsupported Conditional enable rule on inserter 2. */
export const FURNACE_CONDITIONAL_LAYOUT_BUILD: LayoutBuild = {
    ...FURNACE_LAYOUT_BUILD,
    entities: FURNACE_LAYOUT_BUILD.entities.map(entity => (entity.entity_number === 15 && entity.kind === 'inserter'
        ? {
            ...entity,
            overrides: {
                enable_control: {
                    mode: 'CONDITIONAL',
                    rule_set: {
                        operator: 'AND',
                        rules: [{ left: { type: 'CONSTANT', value: 1 }, operator: '>', right: { type: 'CONSTANT', value: 0 } }],
                    },
                },
            },
        }
        : entity)),
};

/**
 * Small scrap-recycling Layout build (built with factorio-draftsman, verified with readLayoutBuild):
 * one recycler at (1, 2) facing north into an infinity chest at (0.5, -0.5) that removes unfiltered items,
 * destroying 0.5 scrap/s at +300% productivity so all twelve direct recycling outputs show in the Flow Diagram.
 */
export const SCRAP_LAYOUT_BUILD: LayoutBuild = {
    format: '3.0',
    setpoint: {
        item: { name: 'scrap', quality: 'normal' },
        items_per_second: 0.5,
        copies: 1,
        counts: 'destroyed',
    },
    research: SCRAP_RESEARCH,
    blueprint_version: 562954250223616,
    blueprint_rest: { item: 'blueprint' },
    entities: [
        {
            entity_number: 1,
            kind: 'machine',
            prototype: 'recycler',
            position: { x: 1, y: 2 },
            number: 1,
            recipe: 'scrap-recycling',
            recipe_quality: 'normal',
        },
        {
            entity_number: 2,
            kind: 'chest',
            prototype: 'infinity-chest',
            position: { x: 0.5, y: -0.5 },
            infinity_settings: { remove_unfiltered_items: true },
            number: 1,
        },
    ],
};
