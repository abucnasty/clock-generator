import { Box, Button, Typography } from '@mui/material';
import type { InserterCoverageIssue, InserterFixOption, OutputTransferSummary } from 'clock-generator/browser';
import type { ChestType } from 'clock-generator/light';
import type { BeltFormData, ChestFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import type { RepeatedUnitsRecovery } from '@/worker/types';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import type { TargetCounts } from '@/utils/targetCounts';
import type { FocusTarget } from '@/utils/firstProblem';
import { AdvisoryLine } from '@/components/AdvisoryLine';
import { CheckErrorAlert } from './CheckErrorAlert';
import { MissingInserterAlert } from './MissingInserterAlert';
import { OutputChestAlert } from '@/components/OutputChestAlert';
import { ValidationPanel } from '@/components/ValidationPanel';
import { entityLabel } from 'clock-generator/light';
import { IMPORTED_AS_ONE_BUILD } from '@/utils/pasteText';

export function BuildValidationPanel({ issues, machines, belts, chests, inserters, output_transfers, onApplyFix, fixUnavailable,
    onSwitchType, onEnableRemoval, onReview, onReviewInserter, recovery, conversion_pending, onConvert, counts, focus_targets = true }: {
    issues: BuildValidationIssue[];
    machines: MachineFormData[]; belts: BeltFormData[]; chests: ChestFormData[]; inserters: InserterFormData[];
    output_transfers?: readonly OutputTransferSummary[] | null;
    onApplyFix: (issue: InserterCoverageIssue, fix: InserterFixOption) => void;
    fixUnavailable?: (fix: InserterFixOption, issue: InserterCoverageIssue) => string | null;
    onSwitchType: (index: number, type: ChestType, disposal?: boolean) => void;
    onEnableRemoval: (index: number) => void;
    onReview: (target: FocusTarget) => void;
    /** Takes the user to the row of an inserter the engine's refusal names */
    onReviewInserter?: (id: number) => void;
    recovery?: RepeatedUnitsRecovery; conversion_pending?: boolean; onConvert?: () => void;
    /** What the target counts, which the engine's words about the machines' capacity follow */
    counts?: TargetCounts;
    focus_targets?: boolean;
}) {
    // the engine's words, and the copy it offers, the same way for a refusal and for repeated copies
    const refusal = (message: string) => <CheckErrorAlert embedded message={message} recovery={recovery} counts={counts}
        machine_count={machines.length} conversion_pending={conversion_pending} onConvert={onConvert} />;
    return <ValidationPanel issues={issues} focus_targets={focus_targets}>{issue => issue.advisory
                    ? <AdvisoryLine advisory={issue.advisory} severity={issue.severity} inserters={inserters} machines={machines}
                        onReviewInserter={onReviewInserter} onReviewMachine={id => onReview({ kind: 'machine-recipe', machine_id: id })} />
                    : issue.chest ? <OutputChestAlert embedded focus_targets={false} chests={[issue.chest.chest]} issues={[issue.chest]} inserters={inserters} belts={belts}
                    onSwitchType={(_index, type, disposal) => onSwitchType(issue.chest!.index, type, disposal)}
                    onEnableRemoval={() => onEnableRemoval(issue.chest!.index)} />
                    : issue.coverage ? <>
                        <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{issue.text}</Typography>
                        <MissingInserterAlert embedded focus_targets={false} issues={[issue.coverage]} machines={machines} belts={belts} chests={chests} inserters={inserters}
                            onApplyFix={onApplyFix} fixUnavailable={fixUnavailable} output_transfers={output_transfers} onEnableRemoval={onEnableRemoval} />
                    </> : issue.source === 'copies' ? (recovery?.conversion.kind === 'available'
                        // the one copy offered, as Check offered it: the copies found and the step that makes it
                        ? refusal(issue.text)
                        : <>
                            <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{IMPORTED_AS_ONE_BUILD}</Typography>
                            <Typography variant="body2">{issue.text}</Typography>
                        </>)
                    : issue.source === 'engine' ? <>
                        {refusal(issue.text)}
                        {/* the inserters the refusal names, each one a step to its row */}
                        {issue.inserters && onReviewInserter && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
                            {issue.inserters.map(id => <Button key={id} size="small" color="inherit" variant="outlined" onClick={() => onReviewInserter(id)}>
                                Review {entityLabel('inserter', id).toLowerCase()}</Button>)}
                        </Box>}
                    </>
                        : <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between' }}>
                            <Typography variant="body2">{issue.text}</Typography>
                            {issue.field_target && <Button size="small" color="inherit" variant="outlined" onClick={() => onReview(issue.field_target!)}>Review setting</Button>}
                        </Box>}
    </ValidationPanel>;
}
