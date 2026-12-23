import { Panel } from '@/components/Panel';
import { useResultsActions, useResultsLog } from './useResults';
import { useTheme } from '@mui/material/styles';
import { themeTokens } from '@/theme/runtimeTokens';
import Clear from '@mui/icons-material/Clear';
import ExpandMore from '@mui/icons-material/ExpandMore';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Box,
    Checkbox,
    FormControlLabel,
    IconButton,
    Paper,
    Typography,
} from '@mui/material';
import { memo, useEffect, useId, useRef } from 'react';
import type { LogMessage } from 'clock-generator/browser';

const ClearLogs = memo(function ClearLogs() {
    const { clearLogs } = useResultsActions();
    const tokens = themeTokens(useTheme());
    return <IconButton size="small" onClick={clearLogs} title="Clear logs"
        sx={{ position: 'absolute', top: 4, right: 4, color: tokens.text.secondary, '&:hover': { color: tokens.text.primary } }}>
        <Clear fontSize="small" />
    </IconButton>;
});

export const DeveloperToolsPanel = memo(function DeveloperToolsPanel() {
    const { logs, stream_logs } = useResultsLog();
    const { onStreamLogsChange } = useResultsActions();
    const tokens = themeTokens(useTheme());
    const logs_end_ref = useRef<HTMLDivElement>(null);

    // Auto-scroll to bottom when new logs arrive
    useEffect(() => {
        logs_end_ref.current?.scrollIntoView({ behavior: 'smooth' });
    }, [logs.length]);

    const getLogColor = (level: LogMessage['level']): string => {
        switch (level) {
            case 'error':
                return tokens.text.error;
            case 'warn':
                return tokens.role.yellow.main;
            case 'debug':
                return tokens.text.secondary;
            default:
                return 'inherit';
        }
    };

    const summary_id = useId();
    return (
        <Panel title="Developer logs" sx={{ mt: 2, mb: 0 }} data-developer-tools="" data-build-anchor="developer">
        <Accordion defaultExpanded slotProps={{ heading: { component: 'h3' }, region: { 'aria-labelledby': summary_id } }}>
            <AccordionSummary id={summary_id} expandIcon={<ExpandMore />}>
                <Typography variant="h6" component="span">
                    Debug Output {logs.length > 0 && `(${logs.length} messages)`}
                </Typography>
            </AccordionSummary>
            <AccordionDetails>
                <Box sx={{ mb: 2 }}>
                    <FormControlLabel
                        control={
                            <Checkbox
                                checked={stream_logs}
                                onChange={(e) => onStreamLogsChange(e.target.checked)}
                            />
                        }
                        label="Show generator log below"
                    />
                </Box>

                <Paper
                    variant="outlined"
                    sx={{
                        bgcolor: tokens.surface.inset,
                        color: tokens.text.primary,
                        p: 1,
                        maxHeight: 400,
                        overflow: 'auto',
                        position: 'relative',
                    }}
                >
                    <ClearLogs />

                    {logs.length === 0 ? (
                        <Typography
                            variant="body2"
                            sx={{ color: tokens.text.secondary, fontStyle: 'italic', py: 2, textAlign: 'center' }}
                        >
                            No logs yet. Turn on the generator log above and press Generate.
                        </Typography>
                    ) : (
                        <Box
                            component="pre"
                            sx={{
                                fontFamily: 'monospace',
                                fontSize: '0.75rem',
                                m: 0,
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                            }}
                        >
                            {logs.map((log, index) => (
                                <Box
                                    key={index}
                                    component="span"
                                    sx={{ color: getLogColor(log.level), display: 'block' }}
                                >
                                    {log.message}
                                </Box>
                            ))}
                            <div ref={logs_end_ref} />
                        </Box>
                    )}
                </Paper>
            </AccordionDetails>
        </Accordion>
        </Panel>
    );
});
