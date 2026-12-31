import type { ReactNode } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { rateText } from '@/utils/layoutPainter';
import { countOf } from '@/utils/undoSnapshot';
import { entriesOf, useBuildEditor, useEditorParts } from '../editorPart';
import type { MachineGrid } from '../model/machineGrid';
import { overridesOf } from '../model/overrides';
import { useEntityWords } from '../useEntityWords';

/** The mark that all machines of a line have in common while they make the same */
const RATE = 'rate';

/** The numbers of machines that all make the same, in the lines that they stand in, and under them the one that is open */
export function NumberRows({ grid: { recipe, lines }, open, children }: { grid: MachineGrid; /** The key of the machine shown under the numbers */ open: string | null; children?: ReactNode }) {
    const { rates, select, point } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const marks = entriesOf(useEditorParts(), part => part.marks);
    const rate_mark = marks.find(({ key }) => key === RATE);
    const { recipeLabel } = useGameNames();
    const { nameOf } = useEntityWords();
    const count = lines.reduce((sum, { machines }) => sum + machines.length, 0);
    return <Box component="section" aria-label={`${recipeLabel(recipe)}, ${countOf(count, 'machine', 'machines')}`} data-number-rows="" sx={{ pb: 1 }}>
        <Typography component="h3" variant="subtitle2" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.75, pt: 1.5, pb: 0.75, fontWeight: 700 }}>
            <FactorioIcon name={recipe.name} recipe size={22} alt="" />{recipeLabel(recipe)}<Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>· {countOf(count, 'machine', 'machines')}</Box>
        </Typography>
        {lines.map(({ label, machines }) => {
            const texts = machines.map(({ entity_number }) => { const rate = rates.get(entity_number); return rate === undefined ? '—' : rateText(rate); });
            const agrees = texts.every(text => text === texts[0]);
            // a small rate has more digits
            const least_width = agrees ? 30 : Math.max(58, 7 * Math.max(...texts.map(({ length }) => length)));
            return <Box key={label} role="group" aria-label={label} sx={{ px: 1.75, pb: 1 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mb: 0.5, fontSize: 13, color: 'text.secondary' }}>
                    <span>{label}</span>
                    {agrees && rate_mark && <span data-line-rate=""><rate_mark.content entity={machines[0]} />{machines.length > 1 && ' each'}</span>}
                </Box>
                <Box sx={{ display: 'grid', gap: 0.5, gridTemplateColumns: `repeat(auto-fill, minmax(${least_width}px, 1fr))` }}>
                    {machines.map((machine, at) => {
                        const overrides = overridesOf(machine, crafting_machines);
                        const suffix = overrides.length > 0 ? `, ${countOf(overrides.length, 'override', 'overrides')}` : '';
                        const base_label = agrees ? nameOf(machine) : `${nameOf(machine)}, ${texts[at]}`;
                        return <ButtonBase key={machine.key} aria-label={`${base_label}${suffix}`} aria-pressed={machine.key === open} data-register-row=""
                            onClick={() => select([machine.entity_number])} onPointerEnter={() => point([machine.entity_number])} onPointerLeave={() => point([])} onFocus={() => point([machine.entity_number])} onBlur={() => point([])}
                            sx={{ flexDirection: 'column', minHeight: { xs: 40, md: 30 }, fontSize: 13.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', border: '1px solid var(--studio-frame)', borderRadius: '3px',
                                '&:hover': { bgcolor: 'var(--studio-ruler)' }, '&.Mui-focusVisible': { outline: '2px solid var(--studio-pulse)' },
                                ...(machine.key === open && { '&, &:hover': { bgcolor: 'var(--studio-head)', borderColor: 'var(--studio-pulse)', boxShadow: 'inset 0 0 0 1px var(--studio-pulse)' } }) }}>
                            {machine.id}
                            {overrides.length > 0 && <Box component="span" data-override-mark={machine.entity_number} title={countOf(overrides.length, 'override', 'overrides')} aria-hidden
                                sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'info.main', flexShrink: 0 }} />}
                            {marks.filter(({ key }) => key !== RATE || !agrees).map(mark => <mark.content key={mark.key} entity={machine} />)}
                        </ButtonBase>;
                    })}
                </Box>
            </Box>;
        })}
        {children}
    </Box>;
}
