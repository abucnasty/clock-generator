import type { ResearchBlock, ResearchBonuses } from "../config/research-block";

// Source of truth for the built-in profiles. The UI owns saved profiles and the last selection.
export type ResearchTemplateId = NonNullable<ResearchBlock["template"]>;
const PRODUCTIVITY_RECIPES = [
    "carbonic-asteroid-crushing", "oxide-asteroid-crushing", "metallic-asteroid-crushing",
    "advanced-carbonic-asteroid-crushing", "advanced-oxide-asteroid-crushing", "advanced-metallic-asteroid-crushing",
    "processing-unit", "scrap-recycling", "steel-plate",
    "casting-steel", "low-density-structure", "casting-low-density-structure",
    "plastic-bar", "bioplastic", "rocket-fuel",
    "rocket-fuel-from-jelly", "ammonia-rocket-fuel", "rocket-part",
];

interface Template {
    id: ResearchTemplateId;
    name: string;
    bonuses: ResearchBonuses;
    /** The numbers that depend on the user's own game, which the template can only guess */
    set_yours: { mining: boolean; recipes: boolean };
}

export const RESEARCH_TEMPLATES: readonly Template[] = [
    {
        id: "no-research",
        name: "No research",
        bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
        set_yours: { mining: false, recipes: false },
    },
    {
        // The final numbers of a force with all research that has a last step done. Each recipe's productivity is at its
        // 300 % cap, and mining productivity is 30000 %, a bonus of 300 in the game's own unit. The id stays as first stored:
        // a saved profile and a saved build name it.
        id: "all-finite-research",
        name: "All research",
        bonuses: {
            mining_drill_productivity_bonus: 30000,
            inserter_stack_size_bonus: 3,
            bulk_inserter_capacity_bonus: 11,
            belt_stack_size_bonus: 3,
            recipes: Object.fromEntries(PRODUCTIVITY_RECIPES.map(name => [name, { productivity_bonus: 300 }])),
        },
        set_yours: { mining: true, recipes: true },
    },
];

export function researchTemplateOf(id: string): Template | undefined {
    return RESEARCH_TEMPLATES.find(template => template.id === id);
}
