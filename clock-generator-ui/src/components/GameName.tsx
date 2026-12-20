import { isItemRef, type ItemRef, type RecipeRef } from "clock-generator/light";
import { Box } from '@mui/material';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { useGameNames } from '../hooks/useGameNames';
import { nameInSentence } from '../utils/entityLabel';
import { nameWithId } from '../utils/gameNames';
import { ItemIcon } from '@/controls/FactorioIcon';

interface GameNameProps {
    id: string | ItemRef | RecipeRef;
    /** Whether the id is an item (fluids and entities too) or a recipe */
    kind?: 'item' | 'recipe' | 'icon';
    /** The adjacent icon shows quality. Keep the full name on hover and for screen readers. */
    with_quality_pip?: boolean;
    /** Lowercase the initial letter where the game name sits inside a sentence. */
    in_sentence?: boolean;
    /** Show an item icon inline with this name. */
    icon_size?: number;
}

/** The in-game name of an id, with the name and id in the hover title */
export function GameName({ id, kind = 'item', with_quality_pip = false, in_sentence = false, icon_size }: GameNameProps) {
    const { itemLabel, plainItemLabel, recipeLabel, iconLabel } = useGameNames();
    const name = isItemRef(id) ? id.name : id;
    const label = kind === 'item' ? itemLabel(id) : kind === 'recipe' ? recipeLabel(id) : iconLabel(name);
    const show_icon = icon_size !== undefined && kind === 'item' && isItemRef(id);
    const plain = (with_quality_pip || show_icon) && kind === 'item' ? plainItemLabel(id) : label;
    const text = in_sentence ? nameInSentence : (value: string) => value;
    const text_label = <span title={nameWithId(label, name)}>{plain === label ? text(label) : <>
        <span aria-hidden>{text(plain)}</span><Box component="span" sx={VISUALLY_HIDDEN}>{text(label)}</Box>
    </>}</span>;
    return show_icon ? <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle', gap: 0.5 }}>
        <ItemIcon item={id} size={icon_size} alt="" />{text_label}
    </Box> : text_label;
}
