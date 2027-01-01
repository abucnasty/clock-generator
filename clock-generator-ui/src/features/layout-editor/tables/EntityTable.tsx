import { memo, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Box, ButtonBase, IconButton, Table, TableBody, TableCell, TableHead, TableRow } from '@mui/material';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { entriesOf, useBuildEditor, useEditorParts, type EditorMark } from '../editorPart';
import { piecesOf, type EditorEntity } from '../model/entities';
import { useEntityWords } from '../useEntityWords';

/** Keep a list of columns while its figures stay the same: a new one draws every row again */
export interface EntityColumn<Entity extends EditorEntity> {
    key: string;
    header: string;
    /** What the heading means */
    title?: string;
    align?: 'right';
    cell: (entity: Entity) => ReactNode;
}

interface EntityTableProps<Entity extends EditorEntity> {
    label: string;
    entities: readonly Entity[];
    /** What stands in the button that selects the row */
    lead: { header: string; cell: (entity: Entity) => ReactNode };
    columns: readonly EntityColumn<Entity>[];
    /** What a row unfolds: the values that no column has */
    details?: ComponentType<{ entity: Entity }>;
    /** The width below which it scrolls sideways */
    min_width?: number;
}

interface RowProps<Entity extends EditorEntity> extends Pick<EntityTableProps<Entity>, 'lead' | 'columns' | 'details'> {
    entity: Entity;
    name: string;
    pieces: readonly number[];
    selected: boolean;
    marks: readonly EditorMark[];
    select: (entity_numbers: Iterable<number>) => void;
    point: (entity_numbers: Iterable<number>) => void;
}

const CELL = { px: 1, py: 0.75, borderColor: 'var(--studio-rule)', fontSize: 14, fontVariantNumeric: 'tabular-nums' } as const;

function EntityTableRow<Entity extends EditorEntity>({ entity, name, pieces, selected, marks, select, point, lead, columns, details }: RowProps<Entity>) {
    const Details = details;
    const [open, setOpen] = useState(false);
    const row = useRef<HTMLTableRowElement>(null);
    // the entity can be selected in the picture, which must not move the page
    useEffect(() => { if (selected) row.current?.scrollIntoView?.({ block: 'nearest' }); }, [selected]);
    const on_row = { 'data-register-row': '' };
    return <>
        <TableRow ref={row} data-entity-row={entity.key} onClick={() => select(pieces)} onPointerEnter={() => point(pieces)} onPointerLeave={() => point([])} onFocus={() => point(pieces)} onBlur={() => point([])}
            sx={{ cursor: 'pointer', '&:hover': { bgcolor: 'var(--studio-ruler)' }, ...(selected && { '&, &:hover': { bgcolor: 'var(--studio-head)' } }) }}>
            <TableCell component="th" scope="row" {...on_row} sx={{ ...CELL, p: 0, borderLeft: '4px solid', borderLeftColor: selected ? 'var(--studio-pulse)' : 'transparent' }}>
                <ButtonBase aria-label={name} aria-pressed={selected}
                    sx={{ display: 'flex', justifyContent: 'flex-start', width: '100%', minHeight: 44, gap: 1, px: 1, py: 0.5, fontFamily: 'inherit', fontSize: 14, fontWeight: 600, textAlign: 'left', '&.Mui-focusVisible': { outline: '2px solid var(--studio-pulse)', outlineOffset: -2 } }}>
                    {lead.cell(entity)}
                    {marks.map(mark => <mark.content key={mark.key} entity={entity} />)}
                </ButtonBase>
            </TableCell>
            {columns.map(({ key, align, cell }) => <TableCell key={key} align={align} {...on_row} sx={CELL}>{cell(entity)}</TableCell>)}
            {Details && <TableCell align="right" sx={{ ...CELL, width: 36, px: 0.25 }}>
                <IconButton size="small" aria-expanded={open} aria-label={`Details of ${name}`} onClick={event => { event.stopPropagation(); setOpen(!open); }}>
                    {open ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
                </IconButton>
            </TableCell>}
        </TableRow>
        {Details && open && <TableRow><TableCell colSpan={columns.length + 2} sx={{ ...CELL, px: 2, pt: 1, pb: 2, bgcolor: 'var(--studio-inset)' }}><Details entity={entity} /></TableCell></TableRow>}
    </>;
}
/** Drawn again only for what it shows: pointing at another row changes the editor, and a table can have hundreds. `memo` loses the kind of entity. */
const Row = memo(EntityTableRow) as typeof EntityTableRow;

/** The entities of a kind to compare: a click selects one, and pointing at it is told to the picture, as in the register */
export function EntityTable<Entity extends EditorEntity>({ label, entities, lead, columns, details, min_width }: EntityTableProps<Entity>) {
    const { entities: all, selection, select, point } = useBuildEditor();
    const parts = useEditorParts();
    const marks = useMemo(() => entriesOf(parts, part => part.marks).filter(({ key }) => key === 'setpoint-limit'), [parts]);
    const { nameOf } = useEntityWords();
    const pieces = useMemo(() => new Map(entities.map(entity => [entity.key, piecesOf(all, entity)])), [all, entities]);
    const heading = { ...CELL, position: 'sticky', top: 0, zIndex: 1, bgcolor: 'var(--studio-panel)', color: 'text.secondary', fontSize: 13, whiteSpace: 'nowrap', borderColor: 'var(--studio-frame)' } as const;
    return <Table size="small" aria-label={label}
        // collapsed borders would put the lines between the rows beside the mark of the selected row, not under it
        sx={{ minWidth: min_width, borderCollapse: 'separate' }}>
        <TableHead><TableRow>
            <TableCell sx={{ ...heading, pl: 1.5 }}>{lead.header}</TableCell>
            {columns.map(({ key, header, title, align }) => <TableCell key={key} align={align} title={title} sx={heading}>{header}</TableCell>)}
            {details && <TableCell sx={heading}><Box component="span" sx={VISUALLY_HIDDEN}>Details</Box></TableCell>}
        </TableRow></TableHead>
        <TableBody>
            {entities.map(entity => {
                const own = pieces.get(entity.key)!;
                return <Row key={entity.key} entity={entity} name={nameOf(entity)} pieces={own} selected={own.some(entity_number => selection.has(entity_number))} marks={marks} select={select} point={point}
                    lead={lead} columns={columns} details={details} />;
            })}
        </TableBody>
    </Table>;
}
