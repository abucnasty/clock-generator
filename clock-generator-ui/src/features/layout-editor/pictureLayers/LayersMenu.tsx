import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Checkbox, FormControlLabel, Popover, Radio, RadioGroup, Typography } from '@mui/material';
import ArrowDropDown from '@mui/icons-material/ArrowDropDown';
import Layers from '@mui/icons-material/Layers';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { useConfigurationState } from '@/features/configuration';
import { POPOVER_MS } from '@/theme/tokens';
import type { PictureLook } from '@/utils/layoutLook';
import { entriesOf, useEditor, useEditorParts } from '../editorPart';
import { NARROW_BELOW } from '../narrow';
import { RateSwitch } from './RateSwitch';

type Choice<Value extends string> = readonly [value: Value, label: string, count?: number];

const BELTS: readonly Choice<keyof PictureLook['belts']>[] = [
    ['items', 'Belt contents'], ['direction', 'Direction'], ['links', 'Underground links'], ['numbers', 'Belt numbers'], ['colours', 'Route colors'], ['stacks', 'Stack sizes'], ['rates', 'Lane rates at target'],
];
const MACHINES: readonly Choice<keyof PictureLook['machines']>[] = [['modules', 'Modules'], ['speed', 'Crafting speed'], ['productivity', 'Productivity'], ['rate', 'Items per second']];
const INSERTERS: readonly Choice<'drops' | 'pickups'>[] = [['drops', 'Drop arrows'], ['pickups', 'Pickup points']];

function Section({ title, icon, children }: { title: string; icon?: string; children: ReactNode }) {
    return <Box role="group" aria-label={title}>
        <Typography component="h3" variant="subtitle2" sx={{ display: 'flex', alignItems: 'center', gap: 1, pt: 1, pb: 0.5, mb: 0.5, fontWeight: 700, borderBottom: '1px solid', borderColor: 'divider' }}>
            {icon && <FactorioIcon name={icon} size={20} alt="" />}{title}
        </Typography>
        {children}
    </Box>;
}

const LINE = { display: 'flex', mx: 0, '& .MuiFormControlLabel-label': { flex: 1, display: 'flex', fontSize: 14 } } as const;
const CONTROL = { p: 0.5, mr: 0.5 } as const;

function Switches<Key extends string>({ choices, on, onToggle }: { choices: readonly Choice<Key>[]; on: (key: Key) => boolean; onToggle: (key: Key) => void }) {
    return choices.map(([key, label]) => <FormControlLabel key={key} label={label} sx={LINE} control={<Checkbox size="small" sx={CONTROL} checked={on(key)} onChange={() => onToggle(key)} />} />);
}

/** One of several, with how many entities a choice is about */
function OneOf<Value extends string>({ label, choices, value, onChange }: { label: string; choices: readonly Choice<Value>[]; value: Value; onChange: (value: Value) => void }) {
    const name = useId();
    return <RadioGroup name={name} aria-label={label} value={value} onChange={event => onChange(event.target.value as Value)}>
        {choices.map(([key, text, count]) => <FormControlLabel key={key} value={key} sx={LINE} control={<Radio size="small" sx={CONTROL} slotProps={{ input: { 'aria-label': text } }} />}
            label={<>{text}{count !== undefined && <Box component="span" sx={{ ml: 'auto', pl: 2, color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{count}</Box>}</>} />)}
    </RadioGroup>;
}

function LayerChoices({ with_rates }: { with_rates: boolean }) {
    const { look, setLook, scene, selection, entities, layers_on, toggleLayer, resetLayers } = useEditor();
    const copies = useConfigurationState().config.setpoint.copies ?? 1;
    const { belts, machines, inserters } = look;
    const others = entriesOf(useEditorParts(), part => part.layers).flatMap(({ key, label }): Choice<string>[] => label === undefined ? [] : [[key, label]]);
    const beacons = scene.boxes.filter(({ kind }) => kind === 'beacon');
    const chosen = new Set(entities.flatMap(({ entity_number, kind, key }) => kind === 'machine' && selection.has(entity_number) ? [key] : []));
    const reaching = beacons.filter(({ reaches }) => reaches?.some(key => chosen.has(key))).length;
    const filtered = scene.items.filter(item => item.kind === 'inserter' && (item.inserter.filters?.items.length ?? 0) > 0).length;
    return <>
        {with_rates && <Box sx={{ pt: 1 }}><RateSwitch /></Box>}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: '1fr 1fr' }, columnGap: 3 }}>
            <Section title="Belts" icon="transport-belt">
                <Switches choices={BELTS} on={key => belts[key]} onToggle={key => setLook({ ...look, belts: { ...belts, [key]: !belts[key] } })} />
                {belts.rates && (
                    <Typography variant="caption" color="textSecondary" sx={{ display: 'block', pl: 3.5, pb: 0.5 }}>
                        {copies > 1 ? `Whole belt (${copies} copies; per-copy lanes show 1 copy)` : 'Whole belt (items/s)'}
                    </Typography>
                )}
            </Section>
            <div>
                <Section title="Machines" icon="assembling-machine-3">
                    <Switches choices={MACHINES} on={key => machines[key]} onToggle={key => setLook({ ...look, machines: { ...machines, [key]: !machines[key] } })} />
                </Section>
                <Section title="Beacons" icon="beacon">
                    <OneOf label="Beacons" choices={[['selected', 'Selected machine', chosen.size > 0 ? reaching : undefined], ['all', 'All beacons', beacons.length], ['off', 'Off']]}
                        value={look.beacons} onChange={beacons => setLook({ ...look, beacons })} />
                </Section>
            </div>
        </Box>
        <Section title="Inserters" icon="bulk-inserter">
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 3 }}>
                <div>
                    <Typography variant="caption" color="textSecondary">Direction</Typography>
                    <Switches choices={INSERTERS} on={key => inserters[key]} onToggle={key => setLook({ ...look, inserters: { ...inserters, [key]: !inserters[key] } })} />
                </div>
                <div>
                    <Typography variant="caption" color="textSecondary">Labels</Typography>
                    <OneOf label="Labels of inserters" choices={[['none', 'None'], ['filters', 'Filters', filtered], ['numbers', 'Numbers'], ['hand', 'Hand size']]}
                        value={inserters.label} onChange={label => setLook({ ...look, inserters: { ...inserters, label } })} />
                </div>
            </Box>
        </Section>
        {others.length > 0 && <Section title="More"><Switches choices={others} on={key => layers_on.has(key)} onToggle={toggleLayer} /></Section>}
        <Box sx={{ display: 'flex', justifyContent: 'flex-end', pt: 1, mt: 0.5, borderTop: '1px solid', borderColor: 'divider' }}>
            <Button size="small" color="inherit" variant="outlined" onClick={resetLayers} sx={{ textTransform: 'none' }}>Reset layers</Button>
        </Box>
    </>;
}

/** What the picture shows of the build. `with_rates` where the bar with the switch of the rates is not on the page. */
export function LayersMenu({ with_rates = false }: { with_rates?: boolean }) {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    return <>
        <Button size="small" color="inherit" variant="outlined" startIcon={<Layers />} endIcon={<ArrowDropDown />} aria-haspopup="dialog" aria-expanded={anchor !== null}
            onClick={event => setAnchor(event.currentTarget)} sx={{ py: 0.5, px: 1.25, fontSize: 13.5, minHeight: { md: 32 }, whiteSpace: 'nowrap', textTransform: 'none' }}>Layers</Button>
        <Popover open={anchor !== null} anchorEl={anchor} onClose={() => setAnchor(null)} transitionDuration={POPOVER_MS} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            slotProps={{ paper: { role: 'dialog', 'aria-label': 'Layers', sx: { px: 2, pb: 1.25, width: { xs: 'calc(100vw - 16px)', [NARROW_BELOW]: 420 }, maxWidth: 'calc(100vw - 16px)', mt: 0.5 } } }}>
            <LayerChoices with_rates={with_rates} />
        </Popover>
    </>;
}
