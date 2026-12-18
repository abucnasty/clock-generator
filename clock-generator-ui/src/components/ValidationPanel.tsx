import { Box, Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { validationIssueElementId, type BuildValidationIssue } from '../utils/buildValidation';

/** The same issue frame and severity in the build and in unsaved entity drafts. */
export function ValidationPanel({ issues, children, focus_targets = true }: {
    issues: BuildValidationIssue[];
    children: (issue: BuildValidationIssue) => ReactNode;
    focus_targets?: boolean;
}) {
    if (!issues.length) return null;
    const errors = issues.filter(issue => issue.blocks_generation);
    const advice = issues.filter(issue => !issue.blocks_generation);
    // the sentence that opens one refusal, said once above the problems it lists
    const lead = errors.find(issue => issue.lead)?.lead;
    const single_advice = focus_targets && !errors.length && advice.length === 1 && !!advice[0].advisory;
    return <Paper component="section" variant="outlined" aria-label="Build check" id={focus_targets ? 'build-validation' : undefined}
        tabIndex={-1} sx={{ mb: 0.5, p: 0.5,
            ...(single_advice && { display: { md: 'grid' }, gridTemplateColumns: 'auto minmax(0, 1fr)', alignItems: 'center', columnGap: 1 }),
            '&:focus': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 1, px: 0.5, mb: single_advice ? 0 : 0.5 }}>
            <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>Build check</Typography>
            <Typography variant="caption" color="text.secondary">
                {[errors.length ? `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}` : '', advice.length ? `${advice.length} ${advice.length === 1 ? 'advisory' : 'advisories'}` : ''].filter(Boolean).join(' · ')}
            </Typography>
        </Box>
        {lead && <Typography variant="body2" sx={{ mb: 1 }}>{lead}</Typography>}
        <Box sx={{ maxHeight: focus_targets ? 480 : '35dvh', overflowY: 'auto', p: 0.5 }}>
            {[...errors, ...advice].map(issue => <Box key={issue.id} id={focus_targets ? validationIssueElementId(issue.id) : undefined}
                role="group" aria-label={issue.text} tabIndex={-1}
                sx={{ p: issue.advisory ? 0.5 : 1, mb: 0.5, border: 1, borderColor: 'divider', borderLeft: 3, borderLeftColor: `${issue.severity}.main`,
                    '&:last-child': { mb: 0 }, '&:focus': { outline: '2px solid', outlineColor: `${issue.severity}.main`, outlineOffset: 2 } }}>
                {/* an advisory line says it with its mark */}
                {!issue.blocks_generation && !issue.advisory && <Typography variant="caption" color="text.secondary" component="p">Advisory · does not block generation</Typography>}
                {children(issue)}
            </Box>)}
        </Box>
    </Paper>;
}
