import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import Add from '@mui/icons-material/Add';
import Delete from '@mui/icons-material/Delete';
import { Box, Button, Checkbox, FormControlLabel, IconButton, Typography } from '@mui/material';
import { formatNumberText } from '@/utils/numberText';
import { ChestType } from 'clock-generator/light';
import type { ReactNode } from 'react';
import {
    isRocketSilo,
    type ChestFormData, type ContainerChestFormData, type ItemCountFormData, type QualityName, type RocketSiloFormData,
    type SlotContainerFormData, type SlotContentFormData,
} from '@/utils/configForm/formData';
import { containerSlotCount, resizedSlotFilters, slotCounts, slotCountsText } from '@/utils/containerSlotFilters';
import { chestLabel } from '@/utils/entityLabel';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { ContainerFilterGrid } from './ContainerFilterGrid';
import { QualityField } from '@/controls/QualityBadge';
import { qualityLabel } from '@/utils/machinePrototype';

interface Props {
    chest: ContainerChestFormData;
    item_names: string[];
    onChange: (update: Partial<ChestFormData>) => void;
    dialog?: boolean;
}

/** The settings worth keeping visible while the editor is closed. */
export function ContainerChestSummary({ chest }: { chest: ContainerChestFormData }) {
    const contents = (chest.contents ?? []).filter(row => row.item !== null);
    const items = contents.reduce((total, row) => total + row.count, 0);
    const stock = items === 0 ? 'Starts empty' : `Starts with ${items} ${items === 1 ? 'item' : 'items'}`;
    const details = isRocketSilo(chest)
        ? [`Speed ${formatNumberText(chest.crafting_speed ?? 1, { max_decimals: 3 })}×`, `Productivity ${formatNumberText(chest.productivity ?? 0)}%`, `Recipe quality: ${qualityLabel(chest.recipe_quality ?? 'normal')}`, chest.remove_cargo ? 'Cargo is taken out continuously' : stock]
        : [
            ...(chest.type === ChestType.CARGO_WAGON ? [`${qualityLabel(chest.quality ?? 'normal')} quality`] : []),
            // the same count as the grid's
            slotCountsText(slotCounts(chest.slot_filters ?? [], containerSlotCount(chest))),
            stock,
        ];
    return <Typography variant="caption">{details.join(' · ')}</Typography>;
}

/**
 * The settings of a car, a tank, a cargo wagon or a rocket silo: a wagon's quality, the slot filters and starting
 * contents of a car, a tank or a wagon, and a silo's recipe quality, crafting speed, productivity and starting contents.
 * What is wrong with a value (a slot past the last, more than a stack) is the generator's to say, on Check.
 */
export function ContainerChestFields({ chest, item_names, onChange, dialog = false }: Props) {
    const name = chestLabel(chest);
    const field_sx = dialog ? { flex: '1 1 160px', minWidth: 0 } : { minWidth: 0, flex: '1 1 140px' };
    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, width: '100%', flexBasis: '100%' }}>
        {isRocketSilo(chest) ? <SiloFields chest={chest} item_names={item_names} onChange={onChange} name={name} field_sx={field_sx} />
            : <SlotFields chest={chest} item_names={item_names} onChange={onChange} name={name} field_sx={field_sx} />}
    </Box>;
}

function SlotFields({ chest, item_names, onChange, name, field_sx }: {
    chest: SlotContainerFormData; item_names: string[]; onChange: Props['onChange']; name: string; field_sx: object;
}) {
    const contents = chest.contents ?? [];
    const nextSlot = (taken: { slot: number }[]) => Math.max(0, ...taken.map(row => row.slot)) + 1;
    const setContents = (rows: SlotContentFormData[]) => onChange({ contents: rows } as Partial<ChestFormData>);
    const setWagonQuality = (quality: QualityName) => {
        const slot_filters = chest.slot_filters && resizedSlotFilters(chest.slot_filters, containerSlotCount(chest), containerSlotCount({ type: chest.type, quality }));
        onChange({ quality, ...(slot_filters !== chest.slot_filters && { slot_filters }) } as Partial<ChestFormData>);
    };
    return <>
        {chest.type === ChestType.CARGO_WAGON && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
            <QualityField value={chest.quality} input_aria_label={`Quality, ${name}`} sx={field_sx}
                onChange={setWagonQuality} />
        </Box>}
        <ContainerFilterGrid chest={chest} item_names={item_names} onChange={slot_filters => onChange({ slot_filters } as Partial<ChestFormData>)} />
        <RowList title="Contents" note="What each slot holds when the build starts, at most a stack."
            add_label="Add contents" onAdd={() => setContents([...contents, { slot: nextSlot(contents), item: null, count: 1 }])}>
            {contents.map((row, index) => <Row key={index} remove_label={`Remove contents ${index + 1}, ${name}`}
                onRemove={() => setContents(contents.filter((_, i) => i !== index))}>
                <NumberField label="Slot" value={row.slot} min={1} step={1} whole size="small" sx={{ width: 96, flexShrink: 0 }}
                    onValueChange={value => setContents(contents.map((it, i) => i === index ? { ...it, slot: value ?? 1 } : it))} />
                <ItemPickerField value={row.item} options={item_names} label="Item" input_aria_label={`Item of contents ${index + 1}, ${name}`}
                    onChange={value => setContents(contents.map((it, i) => i === index ? { ...it, item: value } : it))}
                    sx={{ flex: '1 1 180px', minWidth: 0 }} />
                <NumberField label="Count" value={row.count} min={1} step={1} whole size="small" sx={{ width: 110, flexShrink: 0 }}
                    onValueChange={value => setContents(contents.map((it, i) => i === index ? { ...it, count: value ?? 1 } : it))} />
            </Row>)}
        </RowList>
    </>;
}

function SiloFields({ chest, item_names, onChange, name, field_sx }: {
    chest: RocketSiloFormData; item_names: string[]; onChange: Props['onChange']; name: string; field_sx: object;
}) {
    const contents = chest.contents ?? [];
    const set = (update: Partial<RocketSiloFormData>) => onChange(update as Partial<ChestFormData>);
    const setContents = (rows: ItemCountFormData[]) => set({ contents: rows });
    return <>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
            <QualityField label="Recipe quality" value={chest.recipe_quality} input_aria_label={`Recipe quality, ${name}`} sx={field_sx}
                onChange={recipe_quality => set({ recipe_quality })} />
            <CraftingSpeedField value={chest.crafting_speed ?? null} placeholder="1"
                onValueChange={value => set({ crafting_speed: value ?? undefined })} sx={field_sx} />
            <ProductivityField value={chest.productivity ?? null} placeholder="0"
                onValueChange={value => set({ productivity: value ?? undefined })} sx={field_sx} />
        </Box>
        <Box>
            <FormControlLabel label="Cargo is taken out continuously" sx={{ m: 0 }} control={<Checkbox size="small" checked={chest.remove_cargo === true}
                slotProps={{ input: { 'aria-describedby': `${chest._uuid}-remove-cargo` } }}
                onChange={(_, checked) => set({ remove_cargo: checked || undefined })} />} />
            <Typography id={`${chest._uuid}-remove-cargo`} variant="caption" color="textSecondary" component="p">
                The silo never fills up, so the clock is for the production alone. No launch is modelled.
            </Typography>
        </Box>
        <Typography variant="caption" color="textSecondary">
            Items go into the rocket, up to the weight it lifts. The silo cannot take the rocket part&apos;s ingredients at the
            quality of the recipe. No rocket is built, so productivity changes nothing yet.
        </Typography>
        <RowList title="Contents" note="Not supported yet: the silo must start empty."
            add_label="Add contents" onAdd={() => setContents([...contents, { item: null, count: 1 }])}>
            {contents.map((row, index) => <Row key={index} remove_label={`Remove contents ${index + 1}, ${name}`}
                onRemove={() => setContents(contents.filter((_, i) => i !== index))}>
                <ItemPickerField value={row.item} options={item_names} label="Item" input_aria_label={`Item of contents ${index + 1}, ${name}`}
                    onChange={value => setContents(contents.map((it, i) => i === index ? { ...it, item: value } : it))}
                    sx={{ flex: '1 1 180px', minWidth: 0 }} />
                <NumberField label="Count" value={row.count} min={1} step={1} whole size="small" sx={{ width: 110, flexShrink: 0 }}
                    onValueChange={value => setContents(contents.map((it, i) => i === index ? { ...it, count: value ?? 1 } : it))} />
            </Row>)}
        </RowList>
    </>;
}

function RowList({ title, note, add_label, onAdd, children }: {
    title: string; note: string; add_label: string; onAdd: () => void; children: ReactNode;
}) {
    return <Box role="group" aria-label={title} sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography variant="subtitle2" component="span">{title}</Typography>
            <Typography variant="caption" color="textSecondary" sx={{ flex: '1 1 200px' }}>{note}</Typography>
            <Button size="small" color="inherit" startIcon={<Add />} onClick={onAdd}>{add_label}</Button>
        </Box>
        {children}
    </Box>;
}

function Row({ remove_label, onRemove, children }: { remove_label: string; onRemove: () => void; children: ReactNode }) {
    return <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
        {children}
        <IconButton size="small" color="error" aria-label={remove_label} onClick={onRemove}><Delete fontSize="small" /></IconButton>
    </Box>;
}
