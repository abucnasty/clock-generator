import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import { sameItem, type ItemRef } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { useGameNames } from '@/hooks/useGameNames';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { EntityIcon } from '../EntityIcon';
import { useBuildEditor } from '../editorPart';
import { isRow, type EditorEntity, type RowRef } from '../model/entities';
import { useEntityWords } from '../useEntityWords';

export function Quiet({ children }: { children: ReactNode }) {
    return <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>{children}</Box>;
}

/** The number of an entity and its own picture, with its quality. Where there is little room the number is on the picture. */
export function EntityTile({ entity, narrow = false }: { entity: EditorEntity; narrow?: boolean }) {
    if (narrow) return <Box component="span" sx={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
        <EntityIcon entity={entity} size={30} itself />
        <Box component="span" sx={{ position: 'absolute', right: -3, bottom: -3, px: '3px', borderRadius: '3px', bgcolor: 'var(--studio-panel)', fontSize: 12, lineHeight: '15px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{entity.id}</Box>
    </Box>;
    return <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
        <Box component="span" sx={{ minWidth: 22, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{entity.id}</Box>
        <EntityIcon entity={entity} size={30} itself />
    </Box>;
}

/** An item by its icon, named for a screen reader and when it is pointed at, with what is said of it beside or under it */
export function ItemWith({ item, children, under = false, said }: { item: ItemRef; children?: ReactNode; under?: boolean; /** More than the text beside it says */ said?: string }) {
    const { itemLabel } = useGameNames();
    const name = itemLabel(item);
    return <Box component="span" title={said === undefined ? name : `${name} · ${said}`} sx={{ display: 'inline-flex', verticalAlign: 'middle', flexDirection: under ? 'column' : 'row', alignItems: 'center', gap: under ? 0.25 : 0.5 }}>
        <ItemIcon item={item} size={22} alt="" /><Box component="span" sx={VISUALLY_HIDDEN}>{name} </Box>{children}
    </Box>;
}

export function Items({ items }: { items: readonly ItemRef[] }) {
    return <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', flexWrap: 'wrap', gap: 0.75 }}>
        {items.filter((item, at) => items.findIndex(other => sameItem(other, item)) === at).map(item => <ItemWith key={`${item.name}:${item.quality}`} item={item} />)}
    </Box>;
}

/** One end of an inserter or what a drill drops into, with the number that its own table has */
export function EndOf({ end }: { end: RowRef }) {
    const { entities } = useBuildEditor();
    const { titleOf } = useEntityWords();
    const entity = entities.find(it => isRow(it, end));
    if (entity === undefined) return <>—</>;
    return <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}><EntityIcon entity={entity} size={22} />{titleOf(entity)}</Box>;
}

/** Values that no column has, each with its name */
export function Facts({ facts }: { facts: readonly (readonly [label: string, value: ReactNode] | false)[] }) {
    const shown = facts.filter(fact => fact !== false);
    return <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', columnGap: 2, rowGap: 0.5, m: 0, fontSize: 14, '& dt': { color: 'text.secondary' }, '& dd': { m: 0 } }}>
        {shown.map(([label, value]) => <Box key={label} sx={{ display: 'contents' }}><dt>{label}</dt><dd>{value}</dd></Box>)}
    </Box>;
}
