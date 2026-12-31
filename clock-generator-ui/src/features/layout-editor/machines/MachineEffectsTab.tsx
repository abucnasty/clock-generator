import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import type { ItemRef } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { craftingMachineOf, qualityLabel } from '@/utils/machinePrototype';
import { formatNumberText } from '@/utils/numberText';
import { countOf } from '@/utils/undoSnapshot';
import { useBuildEditor } from '../editorPart';
import type { EntityOf } from '../model/entities';
import { sectionIndexOf } from '../sections/sectionState';
import { MachineEntityLink } from './MachineEntityLink';
import { ModuleSettingsSlot } from './ModuleSettingsSlot';

type Machine = EntityOf<'machine'>;

const EXACT_SPEED = { max_decimals: 7 } as const;
const EXACT_PERCENT = { max_decimals: 2 } as const;

const exactNumber = (value: number, max_decimals = 7) => formatNumberText(value, { max_decimals });
const signedPercent = (value: number) => `${value >= 0 ? '+' : '−'}${formatNumberText(Math.abs(value), EXACT_PERCENT)}%`;
const plainPercent = (value: number) => `${value < 0 ? '−' : ''}${formatNumberText(Math.abs(value), EXACT_PERCENT)}%`;

function effectSummary(parts: { speed: number; productivity: number; energy: number }, count: number, show_energy: boolean): string[] {
    const entries: [string, number][] = [
        ['productivity', parts.productivity],
        ['speed', parts.speed],
        ...(show_energy ? [['energy', parts.energy] as [string, number]] : []),
    ];
    return entries.filter(([, value]) => value !== 0).map(([label, per]) =>
        count === 1 ? `${signedPercent(per)} ${label}` : `${count} × ${signedPercent(per)} = ${signedPercent(count * per)} ${label}`);
}

function bonusEquation(terms: readonly (readonly [string, number])[]): string {
    const shown = terms.filter(([, value]) => value !== 0);
    if (shown.length === 0) return '0%';
    return shown.map(([label, value], index) => {
        if (index === 0) return `${label} ${plainPercent(value)}`;
        return `${value >= 0 ? '+ ' : '− '}${label} ${formatNumberText(Math.abs(value), EXACT_PERCENT)}%`;
    }).join(' ');
}

function groupStatedModules(modules: readonly (ItemRef | null)[] | undefined): { item: ItemRef; count: number; empty: number }[] {
    if (modules === undefined) return [];
    const groups = new Map<string, { item: ItemRef; count: number; empty: number }>();
    for (const held of modules) {
        if (held === null) continue;
        const key = `${held.name}\0${held.quality}`;
        const existing = groups.get(key);
        if (existing) existing.count += 1;
        else groups.set(key, { item: held, count: 1, empty: 0 });
    }
    return [...groups.values()];
}

const CARD_SX = { p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1, bgcolor: 'var(--studio-inset)' } as const;

/** Effects tab: own modules and beacons apart with quality, and exact engine bonus sums including caps and floors. */
export function MachineEffectsTab({ entity }: { entity: Machine }) {
    const { entities, facts, entityOf } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const speed_parts = facts.speedPartsOf(entity);
    const section_info = useMemo(() => sectionIndexOf(entities, facts).infoOf(entity), [entities, facts, entity]);
    const reaching_beacons = useMemo(
        () => (facts.reached_by.get(entity.entity_number) ?? []).map(entityOf).filter((found): found is NonNullable<typeof found> => found !== null),
        [facts.reached_by, entity.entity_number, entityOf],
    );
    const slot_count = entity.stated.modules?.length ?? 0;

    if (speed_parts === null) {
        const stated_groups = groupStatedModules(entity.stated.modules);
        const installed = stated_groups.reduce((sum, group) => sum + group.count, 0);
        const empty_slots = Math.max(0, slot_count - installed);
        const is_furnace = craftingMachineOf(crafting_machines, entity.prototype)?.type === 'furnace';
        const reason = facts.read_state === 'reading' ? 'Updating…'
            : section_info.left_out ? 'Left out of the chosen section. Add it to the section to see calculated speed and productivity.'
                : is_furnace ? 'Connect inserters with known items to see calculated speed and productivity for this furnace.'
                    : entity.stated.recipe === undefined ? 'Choose a recipe to see calculated speed and productivity.'
                        : 'Left out of the clock. No speed or productivity is calculated for it.';
        return <Box sx={{ display: 'grid', gap: 1.5 }}>
            <Typography role={facts.read_state === 'reading' ? 'status' : undefined} variant="body2" color="textSecondary">{reason}</Typography>
            <Box component="section" aria-label="In this machine" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>In this machine</Typography>
                {stated_groups.length > 0 ? stated_groups.map(({ item, count }) => <Box key={`${item.name}:${item.quality}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <ItemIcon item={item} size={22} alt="" />
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {count} × <GameName id={item} with_quality_pip />
                        {item.quality !== 'normal' && ` (${qualityLabel(item.quality)})`}
                    </Typography>
                </Box>) : <Typography variant="body2" color="textSecondary">
                    {slot_count === 0 ? 'This machine has no module slots.' : 'No modules in this machine.'}
                </Typography>}
                {empty_slots > 0 && stated_groups.length > 0 && <Typography variant="caption" color="textSecondary">{countOf(empty_slots, 'empty slot', 'empty slots')}</Typography>}
                <ModuleSettingsSlot entity={entity} />
            </Box>
            <Box component="section" aria-label="From beacons" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
                <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>From beacons</Typography>
                {reaching_beacons.length === 0 ? <Typography variant="body2" color="textSecondary">No beacons in range.</Typography>
                    : <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                        {reaching_beacons.map(beacon => <MachineEntityLink key={beacon.key} entity={beacon} />)}
                    </Box>}
            </Box>
        </Box>;
    }

    const { speed, productivity, energy, own_modules = [], beacon_prototypes = [] } = speed_parts;
    const show_energy = energy !== undefined;
    const own_prod = productivity.own_modules ?? productivity.modules;
    const beacon_prod = productivity.beacons ?? 0;
    const raw_prod = productivity.base + own_prod + beacon_prod + productivity.research;
    const prod_capped = productivity.cap !== null && raw_prod > productivity.cap;
    const prod_floored = raw_prod < 0;
    const prod_total = productivity.cap === null ? Math.max(0, raw_prod) : Math.min(productivity.cap, Math.max(0, raw_prod));

    const raw_speed_bonus = speed === undefined ? 0 : speed.base + speed.modules + speed.beacons;
    const speed_floored = speed !== undefined && raw_speed_bonus < speed.min;
    const raw_energy_bonus = energy === undefined ? 0 : energy.base + energy.modules + energy.beacons;
    const energy_floored = energy !== undefined && raw_energy_bonus < energy.min;

    const installed_count = own_modules.reduce((sum, group) => sum + group.count, 0);
    const empty_slots = Math.max(0, slot_count - installed_count);

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        <Box component="section" aria-label="Calculated before overrides" sx={{ display: 'grid', gap: 1 }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>Calculated before overrides</Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(${show_energy ? 3 : 2}, minmax(0, 1fr))`, gap: 1 }}>
                {speed !== undefined && <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Crafting speed</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {exactNumber(speed.crafting_speed, EXACT_SPEED.max_decimals)}×
                    </Typography>
                    {entity.stated.crafting_speed !== undefined && <Typography variant="caption" sx={{ color: 'info.main', fontWeight: 600 }} component="div">
                        Override: {formatNumberText(entity.stated.crafting_speed)}×
                    </Typography>}
                </Box>}
                <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Productivity</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {plainPercent(prod_total)}
                    </Typography>
                    {entity.stated.productivity !== undefined && <Typography variant="caption" sx={{ color: 'info.main', fontWeight: 600 }} component="div">
                        Override: {formatNumberText(entity.stated.productivity)}%
                    </Typography>}
                </Box>
                {energy !== undefined && <Box sx={CARD_SX}>
                    <Typography variant="caption" color="textSecondary" component="div">Energy</Typography>
                    <Typography variant="body1" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {signedPercent(energy.total)}
                    </Typography>
                    {entity.stated.energy_consumption_bonus !== undefined && <Typography variant="caption" sx={{ color: 'info.main', fontWeight: 600 }} component="div">
                        Override: {formatNumberText(entity.stated.energy_consumption_bonus)}%
                    </Typography>}
                </Box>}
            </Box>
        </Box>

        <Box component="section" aria-label="In this machine" sx={{ display: 'grid', gap: 0.75, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>In this machine</Typography>
            {own_modules.length === 0 ? <Typography variant="body2" color="textSecondary">
                {slot_count === 0 ? 'This machine has no module slots.' : 'No modules in this machine.'}
            </Typography> : <Box sx={{ display: 'grid', gap: 0.75 }}>
                {own_modules.map(group => {
                    const lines = effectSummary(group, group.count, show_energy);
                    return <Box key={`${group.item.name}:${group.item.quality}`} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75 }}>
                        <ItemIcon item={group.item} size={22} alt="" />
                        <Box sx={{ minWidth: 0 }}>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                {group.count} × <GameName id={group.item} with_quality_pip />
                                {group.item.quality !== 'normal' && ` (${qualityLabel(group.item.quality)})`}
                            </Typography>
                            {lines.length > 0 && <Typography variant="caption" color="textSecondary" component="div">
                                {lines.join(' · ')}
                            </Typography>}
                        </Box>
                    </Box>;
                })}
            </Box>}
            {empty_slots > 0 && own_modules.length > 0 && <Typography variant="caption" color="textSecondary">
                {countOf(empty_slots, 'empty slot', 'empty slots')}
            </Typography>}
            <ModuleSettingsSlot entity={entity} />
        </Box>

        <Box component="section" aria-label="From beacons" sx={{ display: 'grid', gap: 1, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>From beacons</Typography>
            {beacon_prototypes.length === 0 ? <Typography variant="body2" color="textSecondary">No beacons in range.</Typography>
                : beacon_prototypes.map(proto => {
                    const given_lines = effectSummary(proto.given, 1, show_energy);
                    return <Box key={proto.prototype} sx={{ display: 'grid', gap: 0.75, ...CARD_SX }}>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 0.5 }}>
                            <Typography variant="body2" sx={{ fontWeight: 700 }}>
                                {proto.count} × <GameName id={proto.prototype} />
                            </Typography>
                            {proto.profile !== 1 && <Typography variant="caption" color="textSecondary">
                                Profile ×{exactNumber(proto.profile, 4)}
                            </Typography>}
                        </Box>
                        {proto.groups.map((group, index) => {
                            const passed_lines = effectSummary(group.passed, group.count, show_energy);
                            return <Box key={`${group.quality}-${index}`} sx={{ display: 'grid', gap: 0.5, pl: 1, borderLeft: '2px solid var(--studio-frame)' }}>
                                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                                    <ItemIcon item={{ name: group.prototype, quality: group.quality }} size={20} alt="" />
                                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                        {group.count} × {qualityLabel(group.quality)} <GameName id={group.prototype} /> (×{exactNumber(group.efficiency, 4)})
                                    </Typography>
                                </Box>
                                {group.modules.length === 0 ? <Typography variant="caption" color="textSecondary">Empty</Typography>
                                    : group.modules.map(mod => <Box key={`${mod.item.name}:${mod.item.quality}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, pl: 0.5 }}>
                                        <ItemIcon item={mod.item} size={18} alt="" />
                                        <Typography variant="caption">
                                            {mod.count} × <GameName id={mod.item} with_quality_pip />
                                            {mod.item.quality !== 'normal' && ` (${qualityLabel(mod.item.quality)})`}
                                            {(() => {
                                                const mod_lines = effectSummary(mod, mod.count, show_energy);
                                                return mod_lines.length > 0 ? ` · ${mod_lines.join(', ')}` : '';
                                            })()}
                                        </Typography>
                                    </Box>)}
                                {passed_lines.length > 0 && <Typography variant="caption" color="textSecondary">
                                    Before profile: {passed_lines.join(' · ')}
                                </Typography>}
                            </Box>;
                        })}
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                            {proto.profile !== 1 ? `After ×${exactNumber(proto.profile, 4)} profile: ` : 'Total from beacons: '}
                            {given_lines.length > 0 ? given_lines.join(' · ') : '0%'}
                        </Typography>
                    </Box>;
                })}
        </Box>

        <Box component="section" aria-label="How the bonuses add up" sx={{ display: 'grid', gap: 1, pt: 1, borderTop: '1px solid var(--studio-frame)' }}>
            <Typography component="h3" variant="subtitle2" sx={{ fontWeight: 700 }}>How the bonuses add up</Typography>

            {speed !== undefined && <Box data-effects-speed="" sx={{ display: 'grid', gap: 0.25 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>Crafting speed</Typography>
                <Typography variant="body2" color="textSecondary">
                    Base {exactNumber(speed.base_speed)}×
                    {speed.quality_multiplier !== 1 && ` × ${exactNumber(speed.quality_multiplier)} (${qualityLabel(entity.quality ?? 'normal')}) = ${exactNumber(speed.quality_speed)}×`}
                </Typography>
                <Typography variant="body2" color="textSecondary">
                    Speed bonus: {bonusEquation([['Base', speed.base], ['Modules', speed.modules], ['Beacons', speed.beacons]])} = {signedPercent(raw_speed_bonus)}
                    {speed_floored && ` → Minimum ${signedPercent(speed.min)}`}
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                    {exactNumber(speed.quality_speed)}× × (100% {speed.total >= 0 ? '+ ' : '− '}{formatNumberText(Math.abs(speed.total), EXACT_PERCENT)}%) = {exactNumber(speed.crafting_speed, EXACT_SPEED.max_decimals)}×
                </Typography>
            </Box>}

            <Box data-effects-productivity="" sx={{ display: 'grid', gap: 0.25 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>Productivity</Typography>
                <Typography variant="body2" color="textSecondary">
                    {bonusEquation([['Base', productivity.base], ['Modules', own_prod], ['Beacons', beacon_prod], ['Research', productivity.research]])} = {plainPercent(raw_prod)}
                    {prod_capped && ` → Capped at ${plainPercent(productivity.cap!)}`}
                    {prod_floored && ' → Minimum 0%'}
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                    Total: {plainPercent(prod_total)}
                </Typography>
            </Box>

            {energy !== undefined && <Box data-effects-energy="" sx={{ display: 'grid', gap: 0.25 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>Energy consumption</Typography>
                <Typography variant="body2" color="textSecondary">
                    {bonusEquation([['Base', energy.base], ['Modules', energy.modules], ['Beacons', energy.beacons]])} = {signedPercent(raw_energy_bonus)}
                    {energy_floored && ` → Minimum ${signedPercent(energy.min)}`}
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                    Total: {signedPercent(energy.total)}
                </Typography>
            </Box>}
        </Box>
    </Box>;
}
