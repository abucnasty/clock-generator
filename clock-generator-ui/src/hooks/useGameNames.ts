import { createContext, useContext, useMemo } from 'react';
import type { ItemRef, RecipeRef } from 'clock-generator/light';
import { NO_NAMES, iconName, itemName, plainItemName, nameIdsInText, recipeName, type GameNames } from '../utils/gameNames';

/** The in-game names of the game data; App provides them. Without a provider every id shows as itself. */
export const GameNamesContext = createContext<GameNames>(NO_NAMES);

/** Recipes the open list leaves out but a typed search finds (the recycling recipes); App provides them */
export const SearchOnlyRecipesContext = createContext<readonly string[]>([]);

/** Recipes that only have normal quality. */
export const NoQualityRecipesContext = createContext<readonly string[]>([]);

/** Stack size of each item from the game data; App provides them. */
export const ItemStackSizesContext = createContext<Readonly<Record<string, number>>>({});

/** Stack sizes of all items from the game data. */
export function useItemStackSizes(): Readonly<Record<string, number>> {
    return useContext(ItemStackSizesContext);
}

interface GameNameLabels {
    names: GameNames;
    /** The name of an item, fluid or entity id */
    itemLabel: (id: string | ItemRef) => string;
    /** The name of an item without its quality, for text beside a pip. */
    plainItemLabel: (id: string | ItemRef) => string;
    /** The name of a recipe id */
    recipeLabel: (id: string | RecipeRef) => string;
    /** The name of an icon's id (an item or a recipe) */
    iconLabel: (id: string) => string;
    /** Text from the engine with an id in brackets, "Machine 1 (logistic-science-pack)", with the id as its name */
    nameIdsIn: (text: string) => string;
}

/** The in-game names, and a label function for each kind of id; the functions change only when the names do */
export function useGameNames(): GameNameLabels {
    const names = useContext(GameNamesContext);
    return useMemo(
        () => ({
            names,
            itemLabel: (id: string | ItemRef) => itemName(names, id),
            plainItemLabel: (id: string | ItemRef) => plainItemName(names, id),
            recipeLabel: (id: string | RecipeRef) => recipeName(names, id),
            iconLabel: (id: string) => iconName(names, id),
            nameIdsIn: (text: string) => nameIdsInText(names, text),
        }),
        [names],
    );
}
