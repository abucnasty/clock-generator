import { isItemRef, type ItemRef, type RecipeRef } from "clock-generator/light";
import { Box } from '@mui/material';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { useGameNames } from '../hooks/useGameNames';
import { nameInSentence } from '../utils/entityLabel';
import { nameWithId } from '../utils/gameNames';
import { ItemIcon } from './ItemIcon';

interface GameNameProps {
    id: string | ItemRef | RecipeRef;
    /** Whether the id is an item (fluids and entities too) or a recipe */
    kind?: 'item' | 'recipe' | 'icon';
    /** The adjacent icon shows quality. Keep the full name on hover and for screen readers. */
    withQualityPip?: boolean;
    /** Lowercase the initial letter where the game name sits inside a sentence. */
    inSentence?: boolean;
    /** Show an item icon inline with this name. */
    iconSize?: number;
}

/** The in-game name of an id, with the name and id in the hover title */
export function GameName({ id, kind = 'item', withQualityPip = false, inSentence = false, iconSize }: GameNameProps) {
    const { itemLabel, plainItemLabel, recipeLabel, iconLabel } = useGameNames();
    const name = isItemRef(id) ? id.name : id;
    const label = kind === 'item' ? itemLabel(id) : kind === 'recipe' ? recipeLabel(id) : iconLabel(name);
    const showIcon = iconSize !== undefined && kind === 'item' && isItemRef(id);
    const plain = (withQualityPip || showIcon) && kind === 'item' ? plainItemLabel(id) : label;
    const text = inSentence ? nameInSentence : (value: string) => value;
    const textLabel = <span title={nameWithId(label, name)}>{plain === label ? text(label) : <>
        <span aria-hidden>{text(plain)}</span><Box component="span" sx={VISUALLY_HIDDEN}>{text(label)}</Box>
    </>}</span>;
    return showIcon ? <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle', gap: 0.5 }}>
        <ItemIcon item={id} size={iconSize} alt="" />{textLabel}
    </Box> : textLabel;
}
