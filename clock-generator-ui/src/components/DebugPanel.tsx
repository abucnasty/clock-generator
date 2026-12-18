import { useTheme } from '@mui/material/styles';
import { themeTokens } from '../theme/runtimeTokens';
import { Clear, ExpandMore } from '@mui/icons-material';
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
import { useEffect, useId, useRef } from 'react';
import type { LogMessage } from 'clock-generator/browser';

interface DebugPanelProps {
    logs: LogMessage[];
    stream_logs: boolean;
    onStreamLogsChange: (enabled: boolean) => void;
    onClearLogs: () => void;
}

export function DebugPanel({
    logs,
    stream_logs,
    onStreamLogsChange,
    onClearLogs,
}: DebugPanelProps) {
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
        // Logging is opt-in through Developer tools; keep its controls open when enabled.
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
                    <IconButton
                        size="small"
                        onClick={onClearLogs}
                        sx={{
                            position: 'absolute',
                            top: 4,
                            right: 4,
                            color: tokens.text.secondary,
                            '&:hover': { color: tokens.text.primary },
                        }}
                        title="Clear logs"
                    >
                        <Clear fontSize="small" />
                    </IconButton>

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
    );
}
