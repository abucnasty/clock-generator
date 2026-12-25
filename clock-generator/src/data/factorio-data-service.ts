import { ChestPrototype, ContainerPrototype, CraftingMachinePrototype, FactorioData, Ingredient, InserterPrototype, InserterResearch, Item, ItemName, ItemPrototypeFields, MiningDrillSpec, QualityName, QualitySpec, Recipe, Resource, ResourceName, RocketSiloPrototype, TransportBeltPrototype } from "./factorio-data-types";
import { MiningDrillType } from "../common/entity-types";
import assert from "../common/assert";
import { hasGameWordsSource, setGameWords, type TextWords } from "../crafting/names/entity-name";
import { isPlainBundledData } from "./bundled-data";
import { isItemRef, itemLabel, itemLabelInError, itemRef, recipeLabel, recipeLabelInError, type ItemRef, type RecipeRef } from "./item-ref";

export type EnrichedIngredient = Ingredient<ItemRef> & {
    item: Item;
}

export interface EnrichedRecipe extends Recipe<ItemRef> {
    /** The item ingredients; the fluids are in `fluid_ingredients` */
    ingredients: EnrichedIngredient[];
    /** The item results; the fluids are in `fluid_results` */
    results: EnrichedIngredient[];
    /** The fluid ingredients, as the game data lists them: not simulated, kept to say so */
    fluid_ingredients: Ingredient<ItemRef>[];
    /** The fluid results, as the game data lists them: not simulated, kept to refuse a fluid-only recipe by name */
    fluid_results: Ingredient<ItemRef>[];
}

export class FactorioDataService {

    private static factorio_data: FactorioData | null = null;
    private static initialized: boolean = false;
    private static revision = 0;
    private static defaultSource: (() => FactorioData) | null = null;
    private static loaded_from_default: boolean = false;
    private static onInitialize?: (data: FactorioData) => void;
    /** Each item's place in `item_order`, made from the data on first use */
    private static item_ranks: Map<string, number> | null = null;
    private static fluids: Set<string> | null = null;

    private static wordsFromData = (): TextWords | undefined => FactorioDataService.isAvailable()
        ? {
            item: id => isItemRef(id) ? FactorioDataService.itemNameInSentence(id) : inSentence(FactorioDataService.prototypeDisplayName(id)),
            recipe: id => FactorioDataService.recipeNameInSentence(id),
        }
        : undefined;

    /** Changes on every explicit initialization, including when the same object has been edited. */
    public static get data_revision(): number { return this.revision; }

    /**
     * Initialize the service with Factorio data.
     * In Node.js, importing `factorio-data-file` makes this happen on first use.
     * In browser, call this with fetched data before using the service.
     */
    public static initialize(data: FactorioData): void {
        this.factorio_data = data;
        this.revision++;
        this.item_ranks = null;
        this.fluids = null;
        this.initialized = true;
        this.loaded_from_default = false;
        this.onInitialize?.(data);
    }

    /**
     * Where the data comes from when it is used before `initialize`: `factorio-data-file` sets the file in resources/.
     */
    public static setDefaultSource(source: () => FactorioData, onInitialize?: (data: FactorioData) => void): void {
        this.defaultSource = source;
        this.onInitialize = onInitialize;
        if (this.factorio_data && !this.loaded_from_default) onInitialize?.(this.factorio_data);
    }

    /**
     * Check if the service has been initialized with data.
     */
    public static isInitialized(): boolean {
        return this.initialized;
    }

    /**
     * Whether the data can be read: initialized, or with a default source to read it from on first use, as in Node once
     * `factorio-data-file` is imported. In the browser, where the data is fetched, it is the same as `isInitialized`.
     */
    public static isAvailable(): boolean {
        return this.initialized || this.defaultSource !== null;
    }

    /** The quiet Node path can inspect its already-loaded bundled data without reading a custom source. */
    public static hasPlainBundledData(): boolean {
        return this.loaded_from_default && hasGameWordsSource(this.wordsFromData) && isPlainBundledData(this.factorio_data);
    }

    /**
     * Get the Factorio data, initializing from the default source if there is one.
     */
    private static getData(): FactorioData {
        if (!this.factorio_data) {
            if (!this.defaultSource) {
                throw new Error(
                    "FactorioDataService not initialized. Call FactorioDataService.initialize(data) with fetched data before use."
                );
            }
            this.factorio_data = this.defaultSource();
            this.initialized = true;
            this.loaded_from_default = true;
        }
        return this.factorio_data;
    }

    /** Whether the game has an item of that name (a module, tool, ammo or capsule counts as an item) */
    public static isItem(name: string): boolean {
        return Object.prototype.hasOwnProperty.call(this.getData().item, name);
    }

    public static isFluid(name: string): boolean {
        if (this.fluids === null) {
            this.fluids = new Set(Object.values(this.getData().recipe).flatMap(recipe => [
                ...(Array.isArray(recipe.ingredients) ? recipe.ingredients : []),
                ...(Array.isArray(recipe.results) ? recipe.results : []),
            ].filter(part => part.type === "fluid").map(part => part.name)));
        }
        return this.fluids.has(name);
    }

    // ============ Recipe Listing Methods ============

    /**
     * Get all recipe names available in the data.
     */
    public static getAllRecipeNames(): string[] {
        return Object.keys(this.getData().recipe);
    }

    /**
     * Get all recipes available in the data.
     */
    public static getAllRecipes(): Recipe[] {
        return Object.values(this.getData().recipe);
    }

    /**
     * Search recipes by name (case-insensitive partial match).
     */
    public static searchRecipes(query: string): Recipe[] {
        const lower_query = query.toLowerCase();
        return this.getAllRecipes().filter(recipe =>
            recipe.name.toLowerCase().includes(lower_query)
        );
    }

    /**
     * Get all item names available in the data (from all item categories).
     */
    public static getAllItemNames(): string[] {
        const data = this.getData();
        return [
            ...Object.keys(data.item)
        ];
    }

    /**
     * Get all resource names available in the data.
     */
    public static getAllResourceNames(): string[] {
        return Object.keys(this.getData().resource);
    }

    public static readonly DEFAULT_ENERGY_REQUIRED = 0.5

    /** The recipe of that name as the data holds it; null when there is none (own keys only) */
    public static findRecipe(recipe: string | RecipeRef): Recipe | null {
        const recipe_name = isRecipeName(recipe) ? recipe : recipe.name;
        const recipes = this.getData().recipe;
        return Object.prototype.hasOwnProperty.call(recipes, recipe_name) ? recipes[recipe_name] : null;
    }

    public static findRecipeOrThrow(ref: string | RecipeRef): EnrichedRecipe {
        const recipe = this.findRecipe(ref);
        if (recipe === null) {
            const label = this.recipeErrorLabel(isRecipeName(ref) ? { name: ref, quality: "normal" } : ref);
            throw new Error(`${label} is not in the game data`);
        }

        const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : []
        // a recipe without results is an empty Lua table in the dump, which is {} in JSON
        const results = Array.isArray(recipe.results) ? recipe.results : []

        const enriched_ingredients: EnrichedIngredient[] = ingredients
            .filter(it => it.type != "fluid")
            .map(ingredient => {
                const name = itemRef(ingredient.name);
                const item = this.findItemOrThrow(name);
                return {
                    ...ingredient,
                    name,
                    item,
                }
            })

        const enriched_results: EnrichedIngredient[] = results
            .filter(it => it.type != "fluid")
            .map(result => {
                const name = itemRef(result.name);
                const item = this.findItemOrThrow(name);
                return {
                    ...result,
                    name,
                    item,
                }
            })

        return {
            ...recipe,
            ingredients: enriched_ingredients,
            results: enriched_results,
            fluid_ingredients: ingredients.filter(it => it.type === "fluid").map(it => ({ ...it, name: itemRef(it.name) })),
            fluid_results: results.filter(it => it.type === "fluid").map(it => ({ ...it, name: itemRef(it.name) })),
            energy_required: recipe.energy_required ?? this.DEFAULT_ENERGY_REQUIRED,
        }
    }

    public static findItemOrThrow(item_name: ItemName): Item {
        const data = this.getData();
        const item = Object.prototype.hasOwnProperty.call(data.item, item_name.name) ? data.item[item_name.name] : undefined;

        if(!item) {
            throw new Error(this.missingItemText(item_name, "is not in the game data"));
        }

        return { ...item, name: item_name };
    }

    /** The ticks an item takes to spoil, as the game data has them; null for an item that does not spoil or that the data does not have */
    public static itemSpoilTicks(item_name: ItemName): number | null {
        const spoil_ticks = this.getData().item[item_name.name]?.spoil_ticks;
        return typeof spoil_ticks === "number" && spoil_ticks > 0 ? spoil_ticks : null;
    }

    /** Every mining drill prototype of the data, in its order */
    public static getAllMiningDrills(): MiningDrillSpec[] {
        return Object.values(this.getData()["mining-drill"]);
    }

    public static getMiningDrillSpec(type: MiningDrillType): MiningDrillSpec {
        const spec = this.getData()["mining-drill"][type];
        assert(spec, `Mining drill spec for type ${type} was not found`);
        return spec;
    }

    /** The inserter prototype of that name; an unknown name is refused (own keys only: "constructor" is no inserter) */
    public static findInserterOrThrow(name: string): InserterPrototype {
        const inserters = this.getData().inserter;
        if (!Object.prototype.hasOwnProperty.call(inserters, name)) {
            throw new Error(`${name} is not an inserter of the game data`);
        }
        return inserters[name];
    }

    /** Every inserter prototype of the data, in its order */
    /** The manifest's other fields of an item (its fuel value and categories, what it spoils into); none for most items */
    public static itemPrototypeFields(item_name: ItemName): ItemPrototypeFields {
        this.findItemOrThrow(item_name);
        return this.getData().item_prototype[item_name.name] ?? {};
    }

    /** The manifest's other fields of every item that has any (a fuel, an item that spoils into another), in the data's order */
    public static getAllItemPrototypeFields(): Record<string, ItemPrototypeFields> {
        return this.getData().item_prototype;
    }

    public static getAllInserters(): InserterPrototype[] {
        return Object.values(this.getData().inserter);
    }

    /** Every transport belt prototype of the data, in the data's order */
    public static getAllTransportBelts(): TransportBeltPrototype[] {
        return Object.values(this.getData().transport_belt);
    }

    /** The transport belt prototype of that name; an unknown name is refused (own keys only) */
    public static findTransportBeltOrThrow(name: string): TransportBeltPrototype {
        const belt = this.findTransportBelt(name);
        if (belt === null) {
            throw new Error(`${name} is not a transport belt of the game data`);
        }
        return belt;
    }

    /** The transport belt prototype of that name; null when the data has none (own keys only) */
    public static findTransportBelt(name: string): TransportBeltPrototype | null {
        const belts = this.getData().transport_belt;
        return Object.prototype.hasOwnProperty.call(belts, name) ? belts[name] : null;
    }

    /** The quality of that name; an unknown name is refused */
    public static findQualityOrThrow(name: string): QualitySpec {
        const qualities = this.getData().quality;
        if (!Object.prototype.hasOwnProperty.call(qualities, name)) {
            throw new Error(`${name} is not a quality of the game data`);
        }
        return qualities[name];
    }

    /** Every quality of the data, in its order */
    public static getAllQualities(): QualitySpec[] {
        return Object.values(this.getData().quality);
    }

    /** The chest prototype of that name (a plain, logistic, infinity or linked chest); null when the data has none (own keys only) */
    public static findChest(name: string): ChestPrototype | null {
        const chests = this.getData().chest;
        return Object.prototype.hasOwnProperty.call(chests, name) ? chests[name] : null;
    }

    /** The container prototype of that name (a car, a tank, a cargo wagon); an unknown name is refused */
    public static findContainerOrThrow(name: string): ContainerPrototype {
        const containers = this.getData().container;
        if (!Object.prototype.hasOwnProperty.call(containers, name)) {
            throw new Error(`${name} is not a container of the game data`);
        }
        return containers[name];
    }

    /**
 * The slots of a container of that prototype and quality: its inventory size, times the quality's cargo wagon
 * multiplier where the prototype lets quality change it (exact at every quality: 40, 50, 60, 70, 100)
 */
    public static containerSlots(name: string, quality: QualityName): number {
        const container = this.findContainerOrThrow(name);
        this.findQualityOrThrow(quality);
        if (!container.quality_affects_inventory_size) {
            return container.inventory_size;
        }
        const multiplier = this.getData().quality_inventory[quality]?.cargo_wagon_inventory_size_multiplier ?? 1;
        return Math.floor(container.inventory_size * multiplier);
    }

    /** The rocket silo prototype of that name; an unknown name is refused */
    public static findRocketSiloOrThrow(name: string): RocketSiloPrototype {
        const silos = this.getData().rocket_silo;
        if (!Object.prototype.hasOwnProperty.call(silos, name)) {
            throw new Error(`${name} is not a rocket silo of the game data`);
        }
        return silos[name];
    }

    /** The crafting machine prototype of that name (an assembling machine or a furnace); null when the data has none */
    public static findCraftingMachine(name: string): CraftingMachinePrototype | null {
        const machines = this.getData().crafting_machine ?? {};
        return Object.prototype.hasOwnProperty.call(machines, name) ? machines[name] : null;
    }

    /**
     * `Item "<English name>" (<quality> quality) <what>`: the data's English name of the item, else its prototype name
     * ("my-mod-item"); an item with an empty name is said to have no name
     */
    private static missingItemText(item: ItemName, what: string): string {
        return `${this.itemErrorLabel(item)} ${what}`;
    }

    public static itemErrorLabel(item: ItemRef): string {
        const names = this.getData().names?.item ?? {};
        return itemLabelInError(item, name => Object.prototype.hasOwnProperty.call(names, name) ? names[name] : name);
    }

    public static recipeErrorLabel(recipe: RecipeRef): string {
        const names = this.getData().names;
        return recipeLabelInError(recipe, id => [names?.recipe, names?.item]
            .find(group => group && Object.prototype.hasOwnProperty.call(group, id))?.[id] ?? id);
    }

    public static prototypeDisplayName(id: string): string {
        const names = this.getData().names?.item ?? {};
        return Object.prototype.hasOwnProperty.call(names, id) ? names[id] : displayNameOfId(id);
    }

    /**
     * The game's English name of an item, fluid or entity id ("Iron plate", "Cargo wagon"); for an id the data does not
     * name, the id with its first letter upper case and its dashes as spaces
     */
    public static itemDisplayName(item: ItemRef): string {
        return itemLabel(item, id => this.prototypeDisplayName(id));
    }

    /**
     * An item's game name for the middle of a sentence, its first letter lower case: "iron plate" for "iron-plate",
     * "military science pack" for "military-science-pack", "power armor MK2" for "power-armor-mk2"
     */
    public static itemNameInSentence(item: ItemRef): string {
        return inSentence(this.itemDisplayName(item));
    }

    /** The game's English name of a recipe id, else of the item of that id, else as `itemDisplayName` makes it */
    public static recipeDisplayName(id: string | RecipeRef): string {
        if (!isRecipeName(id)) return recipeLabel(id, name => this.recipeDisplayName(name));
        const names = this.getData().names?.recipe ?? {};
        return Object.prototype.hasOwnProperty.call(names, id) ? names[id] : this.prototypeDisplayName(id);
    }

    /**
     * A recipe's game name for the middle of a sentence, its first letter lower case: "automation science pack" for
     * "automation-science-pack", "rocket fuel from jelly" for "rocket-fuel-from-jelly"
     */
    public static recipeNameInSentence(id: string | RecipeRef): string {
        return inSentence(this.recipeDisplayName(id));
    }

    /** Every crafting machine prototype of the data, in its order */
    public static getAllCraftingMachines(): CraftingMachinePrototype[] {
        return Object.values(this.getData().crafting_machine ?? {});
    }

    /** An item's weight as the game holds it; an item without one is refused */
    public static itemWeightOrThrow(item: ItemName): number {
        const weights = this.getData().item_weight;
        const prototype = item.name;
        if (!Object.prototype.hasOwnProperty.call(weights, prototype)) {
            throw new Error(this.missingItemText(item, "has no weight in the game data"));
        }
        return weights[prototype];
    }

    /**
     * An item's place in the order the game sorts an inventory (the data's `item_order`): an infinity chest holds its
     * items in their slots in this order, the lowest first. An item the data does not order is refused
     */
    public static itemInventoryRankOrThrow(item: ItemName): number {
        if (this.item_ranks === null) {
            this.item_ranks = new Map(this.getData().item_order.map((name, rank) => [name, rank]));
        }
        const rank = this.item_ranks.get(item.name);
        if (rank === undefined) {
            throw new Error(this.missingItemText(item, "has no place in the item order"));
        }
        return rank;
    }

    /** What all the technologies together add to the hand of an inserter */
    public static inserterResearch(): InserterResearch {
        return this.getData().inserter_research;
    }

    public static getResourceOrThrow(item_name: ResourceName): Resource {
        const resource = this.getData()["resource"][item_name];
        assert(resource, `Resource ${item_name} was not found`);
        return resource;
    }

    /** Use item quality names in the site worker's report prose. */
    public static useQualityNamesInReports(): void {
        setGameWords(() => ({
            item: id => isItemRef(id) ? this.itemNameInSentence(id) : inSentence(this.prototypeDisplayName(id)),
            recipe: id => this.recipeNameInSentence(id),
        }));
    }

    static {
        setGameWords(this.wordsFromData);
    }
}

function isRecipeName(value: unknown): value is string {
    return typeof value === "string";
}

function inSentence(name: string): string {
    return name.charAt(0).toLowerCase() + name.slice(1);
}

/** "iron-plate" as "Iron plate": the name of an id the data does not name */
function displayNameOfId(id: string): string {
    const words = id.replace(/-/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}
