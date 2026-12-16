import { Box, Typography } from '@mui/material';
import type { ClockInsight, SwingBackoffReport } from 'clock-generator/browser';
import type { FuelViewData, ShiftOptionsView } from '../worker/types';
import { FuelPanel } from './FuelPanel';
import { DataTable } from './DataTable';
import { Disclosure } from './Disclosure';
import type { NoteInserter } from './ClockNoteLine';
import { InsightsPanel } from './InsightsPanel';
import { hasShiftPlaces } from '../utils/clockNotes';
import { ShiftRangePanel } from './ShiftRangePanel';
import { SwingBackoffReportDisplay } from './SwingBackoffReportDisplay';
import { nerdStatsLines, nerdStatsRows, type RequestStats } from '../utils/nerdStats';

interface DetailsPanelProps {
    insights: ClockInsight[];
    /** What the clock's notes say when it has none here */
    nothing?: string;
    shiftOptions: ShiftOptionsView | null;
    swingBackoffReport: SwingBackoffReport | null;
    fuelView: FuelViewData | null;
    /** The saved configuration's inserters, which the notes' chips draw */
    inserters?: readonly NoteInserter[];
    onReviewInserter?: (id: number) => void;
    /** What the requests that made this clock simulated */
    madeBy?: readonly RequestStats[];
}

/** Findings are part of Overview directly, without another set of tabs. */
export function DetailsPanel(props: DetailsPanelProps) {
    const rows = nerdStatsRows(props.madeBy);
    const notes = nerdStatsLines(props.madeBy);
    return <Box sx={{ mt: 2 }} data-details="" data-build-anchor="details">
        {/* a back-off that found a swing count that holds is in Model and tested starts */}
        <SwingBackoffReportDisplay report={props.swingBackoffReport} shows="failed" />
        <InsightsPanel insights={props.insights} nothing={props.nothing} inserters={props.inserters} onReviewInserter={props.onReviewInserter}>
            {props.shiftOptions && hasShiftPlaces(props.shiftOptions) && <ShiftRangePanel options={props.shiftOptions} />}
        </InsightsPanel>
        {props.fuelView && <Disclosure summary="Fuel use" sx={{ mt: 2 }}>
            <FuelPanel fuel={props.fuelView} inserters={props.inserters} />
        </Disclosure>}
        {rows.length > 0 && <Disclosure summary="Stats for nerds" sx={{ mt: 2 }} data-nerd-stats="">
            <DataTable label="Clock statistics" hideColumnHeaders rows={rows} rowKey={row => row.label}
                sx={{ maxWidth: 320, '& th, & td': { px: 1, py: 0.5 }, '& td': { fontVariantNumeric: 'tabular-nums' } }}
                columns={[
                    { header: 'Metric', rowHeader: true, cell: row => row.label },
                    { header: 'Value', align: 'right', cell: row => row.value },
                ]} />
            {notes.length > 0 && <Box sx={{ mt: 1 }}>
                {notes.map(line => <Typography key={line} variant="body2" color="text.secondary">{line}</Typography>)}
            </Box>}
        </Disclosure>}
    </Box>;
}
