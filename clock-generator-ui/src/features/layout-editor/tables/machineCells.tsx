import { Box } from '@mui/material';
import ArrowForward from '@mui/icons-material/ArrowForward';
import LocalFireDepartmentOutlined from '@mui/icons-material/LocalFireDepartmentOutlined';
import { formatNumberText } from '@/utils/numberText';
import type { EntityOf } from '../model/entities';
import { useEntityWords } from '../useEntityWords';
import { EntityTile, ItemWith } from './cells';
import type { MachineFigures } from './useMachineFigures';

type Machine = EntityOf<'machine'>;
type Flow = MachineFigures['outputs'][number];

function FlowOf({ flow: { item, rate, per_craft, expected } }: { flow: Flow }) {
    return <ItemWith under item={item} said={`${expected ? 'Expected ' : ''}${rate} · ${formatNumberText(per_craft)} per craft`}>
        <Box component="span" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{rate}</Box>
        {expected && <Box component="span" sx={{ fontSize: 12, color: 'text.secondary' }}>Expected</Box>}
    </ItemWith>;
}

/** What goes into a machine and what comes out, each with its rate under it */
export function MachineFlow({ figures, narrow = false }: { figures: MachineFigures | null; narrow?: boolean }) {
    if (figures === null) return <>—</>;
    const { inputs, fuel, outputs } = figures;
    const column_gap = narrow ? 0.5 : 0.75;
    return <Box component="span" data-machine-flow="" sx={{ display: 'inline-flex', verticalAlign: 'middle', flexWrap: 'wrap', alignItems: 'center', columnGap: column_gap, rowGap: 0.5, fontSize: narrow ? 12 : 13 }}>
        {inputs.map((flow, at) => <FlowOf key={at} flow={flow} />)}
        {fuel && <Box component="span" title="Fuel" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}><LocalFireDepartmentOutlined titleAccess="Fuel" sx={{ fontSize: 16, color: 'text.secondary' }} /><FlowOf flow={fuel} /></Box>}
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', columnGap: column_gap }}>
            <ArrowForward sx={{ fontSize: 16, color: 'text.secondary' }} />
            {outputs.map((flow, at) => <FlowOf key={at} flow={flow} />)}
        </Box>
    </Box>;
}

export function MachineLead({ machine, figures }: { machine: Machine; figures?: MachineFigures | null }) {
    const { titleOf, detailOf } = useEntityWords();
    return <><EntityTile entity={machine} narrow={figures !== undefined} /><Box component="span" sx={{ minWidth: 0 }}>
        {detailOf(machine) || titleOf(machine)}
        {figures !== undefined && <Box component="span" sx={{ display: 'block', mt: 0.5, fontWeight: 400 }}><MachineFlow figures={figures} narrow /></Box>}
    </Box></>;
}
