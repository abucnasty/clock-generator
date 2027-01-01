import { useMemo, type ReactNode } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import { BeltLanePreview } from '@/components/BeltLanePreview';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { countOf } from '@/utils/undoSnapshot';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { entriesOf, useBuildEditor, useEditorParts } from './editorPart';
import { EntityIcon } from './EntityIcon';
import { isRow, listedOf, piecesOf, type EditorEntity, type EntityOf, type SettingsKind } from './model/entities';
import { machineGridOf, type MachineGrid } from './model/machineGrid';
import { isBeaconReceiver } from './model/modules';
import { overridesOf } from './model/overrides';
import { NARROW_BELOW } from './narrow';
import { sectionAccessibleSuffix, sectionIndexOf } from './sections/sectionState';
import { NumberRows } from './tables/NumberRows';
import { useEntityWords } from './useEntityWords';

/** One entity: a click selects it, and pointing at it is told to the picture. The parts' marks stand at its end. */
function RegisterRow({ entity, lead, indent = false, children }: { entity: EditorEntity; lead: ReactNode; indent?: boolean; children: ReactNode }) {
    const { entities, facts, selection, select, point } = useBuildEditor();
    const marks = entriesOf(useEditorParts(), part => part.marks);
    const { nameOf } = useEntityWords();
    const pieces = piecesOf(entities, entity);
    const is_selected = pieces.some(entity_number => selection.has(entity_number));
    const section_index = useMemo(() => sectionIndexOf(entities, facts), [entities, facts]);
    const crafting_machines = useCraftingMachines();
    const overrides = overridesOf(entity, crafting_machines);
    const override_suffix = overrides.length > 0 ? `, ${countOf(overrides.length, 'override', 'overrides')}` : '';
    const label = `${nameOf(entity)}${sectionAccessibleSuffix(section_index.infoOf(entity))}${override_suffix}`;
    return <ButtonBase component="div" role="button" aria-label={label} aria-pressed={is_selected} data-register-row="" onClick={() => select(pieces)}
        onPointerEnter={() => point(pieces)} onPointerLeave={() => point([])} onFocus={() => point(pieces)} onBlur={() => point([])}
        sx={{ display: 'flex', width: '100%', justifyContent: 'flex-start', textAlign: 'left', gap: 1, minHeight: { xs: 40, md: indent ? 31 : 37 }, pl: 1.5, pr: 2, py: 0.5, fontSize: 14,
            borderLeft: '4px solid transparent', ...(!indent && { borderTop: '1px solid var(--studio-rule)' }),
            '&:hover': { bgcolor: 'var(--studio-ruler)' }, '&.Mui-focusVisible': { outline: '2px solid var(--studio-pulse)', outlineOffset: -2 },
            ...(is_selected && { '&, &:hover': { bgcolor: 'var(--studio-head)', borderLeftColor: 'var(--studio-pulse)' } }) }}>
        <Box component="span" sx={{ minWidth: 22, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{lead}</Box>
        <Box component="span" sx={{ flex: 1, minWidth: 0, display: 'flex', flexWrap: { xs: 'wrap', [NARROW_BELOW]: 'nowrap' }, alignItems: 'center', gap: 1, fontWeight: 600 }}>{children}</Box>
        {overrides.length > 0 && <Box component="span" data-override-mark={entity.entity_number} title={countOf(overrides.length, 'override', 'overrides')} aria-hidden
            sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'info.main', flexShrink: 0 }} />}
        {marks.map(mark => <mark.content key={mark.key} entity={entity} />)}
    </ButtonBase>;
}

function MachineRow({ entity }: { entity: EntityOf<'machine' | 'drill'> }) {
    const { titleOf, detailOf } = useEntityWords();
    return <RegisterRow entity={entity} lead={entity.id}><EntityIcon entity={entity} size={22} />{detailOf(entity) || titleOf(entity)}</RegisterRow>;
}

/** An inserter with its two ends, or under one of them with the other alone */
function InserterRow({ entity, under }: { entity: EntityOf<'inserter'>; under?: EditorEntity }) {
    const { entities, facts } = useBuildEditor();
    const { titleOf } = useEntityWords();
    const { row } = entity;
    const endOf = (end: { type: string; id: number }) => {
        const found = entities.find(it => isRow(it, end));
        return found === undefined ? '' : titleOf(found);
    };
    const quiet = (text: string) => <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>{text}</Box>;
    const other = row !== null && under !== undefined && (isRow(under, row.sink) ? { word: 'from', end: row.source } : { word: 'to', end: row.sink });
    return <RegisterRow entity={entity} lead={entity.id} indent={under !== undefined}>
        {row === null ? <><EntityIcon entity={entity} size={20} />{titleOf(entity)}{facts.chosen === null && quiet('Left out')}</>
            : other ? <><Box component="span" sx={{ width: 34, fontWeight: 400, color: 'text.secondary' }}>{other.word}</Box>{endOf(other.end)}</>
                : <><EntityIcon entity={entity} size={20} />{endOf(row.source)}{quiet('to')}{endOf(row.sink)}</>}
    </RegisterRow>;
}

function BeltRow({ entity }: { entity: EntityOf<'belt'> }) {
    const { titleOf } = useEntityWords();
    return <RegisterRow entity={entity} lead={entity.id}>
        {entity.row === null ? <EntityIcon entity={entity} size={22} /> : <BeltLanePreview belt={entity.row} />}{titleOf(entity)}
        <Box component="span" sx={{ flex: 1 }} />
        {entity.row?.lanes.map(({ ingredient }, lane) => <Box component="span" key={lane} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontWeight: 400 }}>
            L{lane + 1} {ingredient === null ? 'empty' : <><ItemIcon item={ingredient} size={20} alt="" titled /><Box component="span" sx={VISUALLY_HIDDEN}><GameName id={ingredient} /></Box></>}
        </Box>)}
    </RegisterRow>;
}

function PlainRow({ entity }: { entity: EditorEntity }) {
    const { titleOf, detailOf } = useEntityWords();
    return <RegisterRow entity={entity} lead={entity.id}><EntityIcon entity={entity} size={22} />{titleOf(entity)}<Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>{detailOf(entity)}</Box></RegisterRow>;
}

function EntityRow({ entity }: { entity: EditorEntity }) {
    if (entity.kind === 'machine' || entity.kind === 'drill') return <MachineRow entity={entity} />;
    if (entity.kind === 'inserter') return <InserterRow entity={entity} />;
    return entity.kind === 'belt' ? <BeltRow entity={entity} /> : <PlainRow entity={entity} />;
}

const isInserter = (entity: EditorEntity): entity is EntityOf<'inserter'> => entity.kind === 'inserter';

function RegisterSection({ title, children }: { title: string; children: ReactNode }) {
    return <Box component="section" aria-label={title} sx={{ pb: 1 }}>
        <Typography component="h3" variant="subtitle2" sx={{ px: 1.75, pt: 1.5, pb: 0.75, fontWeight: 700 }}>{title}</Typography>
        {children}
    </Box>;
}

interface GroupOf { entity: EditorEntity; inserters: readonly EntityOf<'inserter'>[] }

const isOpen = ({ entity, inserters }: GroupOf, selected: EditorEntity | null) => selected !== null && (selected.key === entity.key || inserters.some(({ key }) => key === selected.key));

/** An entity with the inserters at it, which unfold while one of them or the entity itself is selected */
function Group({ entity, inserters }: GroupOf) {
    const { selected } = useBuildEditor();
    const is_open = isOpen({ entity, inserters }, selected);
    return <><EntityRow entity={entity} />{is_open && inserters.map(inserter => <InserterRow key={inserter.key} entity={inserter} under={entity} />)}</>;
}

/** The machines as their numbers, with the open one and its inserters under them */
function MachineNumbers({ grid, groups }: { grid: MachineGrid; groups: readonly GroupOf[] }) {
    const { selected } = useBuildEditor();
    const open = groups.find(group => isOpen(group, selected));
    return <NumberRows grid={grid} open={open?.entity.key ?? null}>{open && <Group {...open} />}</NumberRows>;
}

/** Everything: each machine with the inserters at it, each belt with those that no machine has, connected beacons, then the rest */
export function AllRows() {
    const { entities, facts, edit_data } = useBuildEditor();
    const { grid, sections, beacons, rest } = useMemo(() => {
        const inserters = listedOf(entities, ['inserter']).filter(isInserter);
        const taken = new Set<string>();
        const groupsOf = (kinds: readonly SettingsKind[]) => {
            const groups = listedOf(entities, kinds).map(entity => ({
                entity, inserters: inserters.filter(({ key, row }) => !taken.has(key) && row !== null && (isRow(entity, row.source) || isRow(entity, row.sink))),
            }));
            // an inserter from one machine to another is listed with both
            for (const group of groups) for (const { key } of group.inserters) taken.add(key);
            return groups;
        };
        const sections = ([['Machines and their inserters', ['machine']], ['Mining drills', ['drill']], ['Belts and what fills them', ['belt']], ['Chests', ['chest']]] as const)
            .map(([title, kinds]) => ({ title, groups: groupsOf(kinds) })).filter(({ groups }) => groups.length > 0);
        const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
        const all_beacons = listedOf(entities, ['beacon']);
        const reachesMachine = (beacon: EditorEntity) => (facts.reaches.get(beacon.entity_number) ?? []).some(target_number => {
            const target = by_number.get(target_number);
            if (target === undefined) return false;
            return edit_data !== null
                ? isBeaconReceiver(edit_data, target)
                : target.kind === 'machine' || target.kind === 'drill' || target.kind === 'chest';
        });
        const beacons = all_beacons.filter(reachesMachine);
        const unconnected_beacons = all_beacons.filter(beacon => !reachesMachine(beacon));
        return {
            grid: machineGridOf(entities),
            sections,
            beacons,
            rest: [...inserters.filter(({ key }) => !taken.has(key)), ...unconnected_beacons, ...listedOf(entities, ['other'])],
        };
    }, [entities, facts.reaches, edit_data]);
    return <>
        {sections.map(({ title, groups }) => grid !== null && groups[0].entity.kind === 'machine' ? <MachineNumbers key={title} grid={grid} groups={groups} /> : <RegisterSection key={title} title={title}>{groups.map(group => <Group key={group.entity.key} {...group} />)}</RegisterSection>)}
        {beacons.length > 0 && <RegisterSection title="Beacons">{beacons.map(entity => <EntityRow key={entity.key} entity={entity} />)}</RegisterSection>}
        {rest.length > 0 && <RegisterSection title="Not connected">{rest.map(entity => <EntityRow key={entity.key} entity={entity} />)}</RegisterSection>}
    </>;
}

/** The entities of one kind, one after another */
export function KindRows({ kinds }: { kinds: readonly SettingsKind[] }) {
    const { entities } = useBuildEditor();
    return <>{listedOf(entities, kinds).map(entity => <EntityRow key={entity.key} entity={entity} />)}</>;
}
