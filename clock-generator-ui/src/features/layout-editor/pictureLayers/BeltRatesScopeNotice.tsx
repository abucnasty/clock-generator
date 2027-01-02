import { Box, Typography } from '@mui/material';
import { isPositiveRate } from 'clock-generator/light';
import { useConfigurationState } from '@/features/configuration';
import { useEditor, type Editor } from '../editorPart';
import { hasBlockingQuestions } from '../questions/questionState';

function assertNever(value: never): never {
    throw new Error(`Unhandled belt rates notice state: ${String(value)}`);
}

type NoticeState = {
    readonly text: string;
    readonly settled: boolean;
    readonly unavailable: boolean;
};

function partialReadReasonOf(build_state: Editor['build_state']): string {
    if (build_state.kind === 'problems') {
        const problem = build_state.problems.find(entry => entry.kind === 'problem') ?? build_state.problems[0];
        if (problem !== undefined && problem.text.trim().length > 0) return problem.text;
    }
    return 'resolve build problems first';
}

function noticeOf(
    editor: Pick<Editor, 'entities' | 'scene' | 'facts' | 'build_state' | 'open_questions' | 'belt_rates_status' | 'belt_rates_error'>,
    setpoint: { readonly item: unknown; readonly items_per_second: Parameters<typeof isPositiveRate>[0]; readonly copies?: number },
): NoticeState {
    const { entities, scene, facts, build_state, open_questions, belt_rates_status, belt_rates_error } = editor;
    switch (facts.read_state) {
        case 'reading':
            return { text: 'Lane rates at target · reading build…', settled: false, unavailable: false };
        case 'failed':
        case 'refused':
        case 'problem':
            return {
                text: `Lane rates at target unavailable · ${facts.read_error ?? 'the build could not be read'}`,
                settled: false,
                unavailable: true,
            };
        case 'current': {
            if (entities.length === 0) {
                return { text: 'Lane rates at target · no belts in build', settled: true, unavailable: false };
            }
            if (hasBlockingQuestions(open_questions)) {
                return { text: 'Lane rates at target unavailable · answer open questions first', settled: false, unavailable: true };
            }
            if (facts.read_ready !== true) {
                return { text: `Lane rates at target unavailable · ${partialReadReasonOf(build_state)}`, settled: false, unavailable: true };
            }
            if (setpoint.item === null || !isPositiveRate(setpoint.items_per_second)) {
                return { text: 'Lane rates at target unavailable · set a target item and rate', settled: false, unavailable: true };
            }
            switch (belt_rates_status) {
                case 'calculating':
                    return { text: 'Lane rates at target · calculating…', settled: false, unavailable: false };
                case 'error':
                    return {
                        text: `Lane rates at target unavailable · ${belt_rates_error ?? 'Could not calculate lane rates at the setpoint.'}`,
                        settled: false,
                        unavailable: true,
                    };
                case 'settled': {
                    const copies = setpoint.copies ?? 1;
                    const text = scene.lines.size === 0
                        ? 'Lane rates at target · no belts in build'
                        : copies > 1
                            ? `Lane rates at target, items/s · whole belt (${copies} copies; per-copy lanes show 1 copy) · — not known`
                            : 'Lane rates at target, items/s · whole belt · — not known';
                    return { text, settled: true, unavailable: false };
                }
                case 'idle':
                    return { text: 'Lane rates at target unavailable · build is not ready', settled: false, unavailable: true };
                default:
                    return assertNever(belt_rates_status);
            }
        }
        default:
            return assertNever(facts.read_state);
    }
}

/**
 * Quiet badge over the picture while "Lane rates at target" is on: switches exhaustively over every read and query
 * state so "calculating…" appears only while a query is genuinely running, and names units, copy scope, the meaning of
 * "—", or why rates are unavailable.
 */
export function BeltRatesScopeNotice() {
    const editor = useEditor();
    const { setpoint } = useConfigurationState().config;
    if (!editor.look.belts.rates) return null;

    const { text, settled, unavailable } = noticeOf(editor, setpoint);

    return (
        <Box
            data-belt-rates-notice=""
            {...(settled ? { 'data-belt-rates-scope': '' } : {})}
            {...(unavailable ? { 'data-belt-rates-error': '' } : {})}
            sx={{
                position: 'absolute',
                top: 8,
                left: 8,
                maxWidth: 'calc(100% - 16px)',
                pointerEvents: 'none',
                px: editor.narrow ? 0.75 : 1,
                py: 0.25,
                borderRadius: 1,
                bgcolor: 'color-mix(in srgb, var(--studio-panel) 92%, transparent)',
                border: `1px solid ${unavailable ? 'var(--studio-warning)' : 'var(--studio-control)'}`,
            }}
        >
            <Typography variant="caption" sx={{ color: unavailable ? 'var(--studio-warning)' : 'var(--studio-detail)', fontSize: editor.narrow ? 11 : 12, lineHeight: 1.3, display: 'block' }}>
                {text}
            </Typography>
        </Box>
    );
}
