import Close from '@mui/icons-material/Close';
import { Box, IconButton, Typography } from '@mui/material';
import type { Config } from 'clock-generator/browser';
import { sameItem } from 'clock-generator/light';
import { Fragment, useLayoutEffect, useRef } from 'react';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { WithQuality } from '@/controls/QualityBadge';
import { useGameNames } from '@/hooks/useGameNames';
import { timingPaint } from '@/theme/timingPaint';
import { entityLabelIn, nameInSentence } from '@/utils/entityLabel';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { pinnedOf } from '@/utils/layoutClockLayers';
import type { SceneItem } from '@/utils/layoutRouteScene';
import { timelineStateLabel, timelineStateStyle } from '../timing/timelinePresentation';
import type { ReplayRecordingState } from './replayCompare';
import { armPositionLabel, formatEventText, panelItemKey, panelNum, panelRowLabel, stockLimitNote, stockValueText, syncEventNodes, type PanelFormatters } from './replayPanelSync';
import { entityStateAt, type LayoutEntityReplayState, type LayoutReplayIndex, type ReplayStock, type UnrecordedReason } from './replayState';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const SECTION_LABEL = {
    fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase',
    color: 'var(--studio-secondary)', mb: 0.5,
} as const;

function unrecordedCopy(reason: UnrecordedReason): { heading: string; detail: string } {
    switch (reason) {
        case 'outside-supply':
            return {
                heading: 'Outside supply',
                detail: 'Feeds a belt from outside the clocked build. It is left out of the recording and stays always enabled.',
            };
        case 'other-section':
            return {
                heading: 'Not in the clocked section',
                detail: 'This entity belongs to another section of the build and was not part of this clock’s recording.',
            };
        case 'not-clocked':
            return {
                heading: 'Not part of the clock',
                detail: 'This entity is not simulated as a clocked machine, drill, inserter, or chest in this clock.',
            };
        case 'unrecorded':
            return {
                heading: 'No recording for this entity',
                detail: 'This clock has no recording of this entity.',
            };
    }
}

function itemPrototypeOf(item: SceneItem | undefined): { name?: string; quality?: string } {
    if (!item) return {};
    if (item.kind === 'box') return { name: item.box.icon ?? item.box.name, quality: item.box.quality };
    if (item.kind === 'piece') return { name: item.piece.name };
    if (item.kind === 'inserter') return { name: item.inserter.name };
    return {};
}

interface ReplayInspectorProps {
    onPanelRef: (node: HTMLElement | null) => void;
    picture: BuildPicture;
    config: Config | null;
    index: LayoutReplayIndex | null;
    recording_state: ReplayRecordingState;
    entity_key: string;
    tick: number;
    variant: 'side' | 'dock' | 'phone';
    onClose(): void;
}

/** Entity state panel for one selected entity in Layout replay; reads only `entityStateAt`. */
export function ReplayInspector({ onPanelRef, picture, config, index, recording_state, entity_key, tick, variant, onClose }: ReplayInspectorProps) {
    const { iconLabel, itemLabel, recipeLabel } = useGameNames();
    const chests = config?.chests;
    const item = picture.scene.by_key.get(entity_key);
    const pinned = pinnedOf(picture, new Set([entity_key]));
    const proto = itemPrototypeOf(item);
    const title = pinned !== null ? entityLabelIn(chests, pinned.kind, pinned.id) : proto.name ? iconLabel(proto.name) : entity_key;
    const state: LayoutEntityReplayState | null = recording_state.kind === 'ready' && index ? entityStateAt(index, entity_key, tick) : null;
    const shown_tick = recording_state.kind === 'ready' && index
        ? Math.max(0, Math.min(index.recording.end_tick, Math.floor(tick)))
        : Math.max(0, Math.floor(tick));
    const subtitle = state?.kind === 'recorded' && state.recipe
        ? recipeLabel(state.recipe)
        : item?.kind === 'box' && item.box.corner
            ? (item.box.corner.recipe ? recipeLabel(item.box.corner.name) : itemLabel(item.box.corner.name))
            : proto.name ? iconLabel(proto.name) : '';
    const formatters: PanelFormatters = { chests, itemLabel };
    const hand_items = state?.kind === 'recorded' && state.entity_type === 'inserter' ? (index?.extras.get(state.row_id)?.hand_items ?? []) : [];
    const event_lines = state?.kind === 'recorded'
        ? [...state.events.map(ev => formatEventText(ev, true, formatters)), ...state.transfers.map(ev => formatEventText(ev, false, formatters))]
        : state?.kind === 'belt'
            ? state.transfers.map(ev => formatEventText(ev, false, formatters))
            : [];
    const events_ref = useRef<HTMLUListElement | null>(null);
    const events_empty_ref = useRef<HTMLSpanElement | null>(null);
    useLayoutEffect(() => {
        syncEventNodes(events_ref.current, events_empty_ref.current, event_lines);
    });

    const section = (label: string, body: React.ReactNode) => (
        <Box sx={{ pt: 1, mt: 1, borderTop: '1px solid var(--studio-rule)' }}>
            <Typography component="h3" sx={SECTION_LABEL}>{label}</Typography>
            {body}
        </Box>
    );

    const stockList = (stocks: readonly ReplayStock[]) => (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.45 }}>
            {stocks.map(stock => {
                const limit_note = stockLimitNote(stock);
                return (
                    <Box component="li" key={stock.id} sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, fontSize: 12.5 }}>
                        <Box sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0, color: 'var(--studio-detail)' }}>
                                {stock.item ? <GameName id={stock.item} icon_size={16} /> : <span>{stock.label}</span>}
                                {stock.kind === 'output' && <Typography component="span" variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11 }}>(output)</Typography>}
                            </Box>
                            {limit_note && (
                                <Typography component="span" data-panel-stock-note={stock.id} variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11, lineHeight: 1.25 }}>
                                    {limit_note}
                                </Typography>
                            )}
                        </Box>
                        <Typography component="span" data-panel-stock={stock.id} sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 12.5, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)', flexShrink: 0 }}>
                            {stockValueText(stock)}
                        </Typography>
                    </Box>
                );
            })}
        </Box>
    );

    const panel_sx = variant === 'side'
        ? { width: 336, flexShrink: 0, borderLeft: '1px solid var(--studio-edge)', minHeight: 0, overflowY: 'auto' as const }
        : variant === 'dock'
            ? { height: 'clamp(170px, 28vh, 260px)', flexShrink: 0, borderTop: '1px solid var(--studio-edge)', overflowY: 'auto' as const }
            : { borderTop: '1px solid var(--studio-edge)', flexShrink: 0 };

    return (
        <Box ref={onPanelRef} component="aside" aria-label={`Details of ${title}`} data-replay-panel="" data-replay-panel-entity={entity_key} data-replay-panel-variant={variant}
            sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, bgcolor: 'var(--studio-panel)', ...panel_sx }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.25, py: 0.75, bgcolor: 'var(--studio-head)', borderBottom: '1px solid var(--studio-edge)', flexShrink: 0 }}>
                {proto.name && (
                    <WithQuality quality={proto.quality} size={26}>
                        <FactorioIcon name={proto.name} size={26} alt="" />
                    </WithQuality>
                )}
                <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography component="h2" variant="subtitle2" noWrap sx={{ fontWeight: 700, color: 'var(--studio-overlay)', lineHeight: 1.2 }}>
                        {title}
                    </Typography>
                    {subtitle && subtitle !== title && (
                        <Typography variant="caption" noWrap component="div" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5, lineHeight: 1.25 }}>
                            {subtitle}
                        </Typography>
                    )}
                </Box>
                <Typography component="span" data-panel-tick="" sx={{ fontFamily: MONO, fontSize: 11.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-accent)', whiteSpace: 'nowrap' }}>
                    {`Tick ${shown_tick}`}
                </Typography>
                <IconButton size="small" aria-label="Close entity panel" onClick={onClose} sx={{ p: 0.35, color: 'var(--studio-label)' }}>
                    <Close sx={{ fontSize: 17 }} />
                </IconButton>
            </Box>

            <Box sx={{ p: 1.25, flex: 1, minHeight: 0 }}>
                {recording_state.kind === 'loading' ? (
                    <Typography variant="body2" role="status" sx={{ color: 'var(--studio-quiet)', fontSize: 12.5 }}>
                        Recording this clock’s activity…
                    </Typography>
                ) : recording_state.kind === 'failed' ? (
                    <Typography variant="body2" role="status" sx={{ color: 'var(--studio-danger)', fontSize: 12.5 }}>
                        {recording_state.message}
                    </Typography>
                ) : recording_state.kind === 'empty' ? (
                    <Typography variant="body2" role="status" sx={{ color: 'var(--studio-quiet)', fontSize: 12.5 }}>
                        Nothing recorded in this period.
                    </Typography>
                ) : recording_state.kind === 'missing' || state === null ? (
                    <Typography variant="body2" role="status" sx={{ color: 'var(--studio-quiet)', fontSize: 12.5 }}>
                        No recording available for this clock.
                    </Typography>
                ) : state.kind === 'unrecorded' ? (() => {
                    const copy = unrecordedCopy(state.reason);
                    return (
                        <Box data-panel-reason={state.reason}>
                            <Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'var(--studio-title)', mb: 0.5 }}>{copy.heading}</Typography>
                            <Typography variant="body2" sx={{ color: 'var(--studio-detail)', fontSize: 12.5, lineHeight: 1.45 }}>{copy.detail}</Typography>
                        </Box>
                    );
                })() : state.kind === 'belt' ? (
                    <Box data-panel-reason="belt">
                        <Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'var(--studio-title)', mb: 0.5 }}>Items on belts are not recorded</Typography>
                        <Typography variant="body2" sx={{ color: 'var(--studio-detail)', fontSize: 12.5, lineHeight: 1.45 }}>
                            {state.note ?? 'Physical belt occupancy is not recorded. Inspect connected pickups and deliveries.'}
                        </Typography>
                        {state.items.length > 0 && section('Configured items', (
                            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                                {state.items.map((ref, i) => <Box key={i} sx={{ fontSize: 12.5, color: 'var(--studio-detail)' }}><GameName id={ref} icon_size={15} /></Box>)}
                            </Box>
                        ))}
                        {state.row_id !== null && section('Events at this tick', (
                            <>
                                <Typography ref={events_empty_ref} data-panel-events-empty="" variant="caption" hidden={event_lines.length > 0} sx={{ color: 'var(--studio-quiet)', fontSize: 12 }}>
                                    No transfers at this tick
                                </Typography>
                                <Box component="ul" ref={events_ref} data-panel-events="" hidden={event_lines.length === 0} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.35, '&[hidden]': { display: 'none' } }} />
                            </>
                        ))}
                    </Box>
                ) : (
                    <Box data-panel-recorded={state.entity_type}>
                        {state.state !== undefined && (
                            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                                <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.65, minWidth: 0 }}>
                                    <Box aria-hidden data-panel-state-swatch="" sx={{ width: 14, height: 10, borderRadius: '2px', border: '1px solid var(--studio-control)', flexShrink: 0, ...timingPaint(timelineStateStyle(state.state)) }} />
                                    <Typography data-panel-state-label="" variant="body2" sx={{ fontWeight: 700, fontSize: 13, color: 'var(--studio-title)' }}>
                                        {timelineStateLabel(state.state)}
                                    </Typography>
                                </Box>
                                {state.enabled !== undefined && (
                                    <Typography data-panel-enabled="" variant="caption" sx={{ fontSize: 11.5, fontWeight: 600, color: 'var(--studio-quiet)', whiteSpace: 'nowrap' }}>
                                        {state.enabled ? 'Circuit enabled' : 'Circuit disabled'}
                                    </Typography>
                                )}
                            </Box>
                        )}

                        {state.entity_type === 'inserter' && (
                            <>
                                {(state.source || state.sink) && (
                                    <Typography variant="caption" component="div" sx={{ mt: 0.5, color: 'var(--studio-quiet)', fontSize: 12 }}>
                                        {state.source ? panelRowLabel(state.source, chests) : '—'} → {state.sink ? panelRowLabel(state.sink, chests) : '—'}
                                    </Typography>
                                )}
                                {section('Hand', (
                                    <Box sx={{ fontSize: 12.5, color: 'var(--studio-title)' }}>
                                        <Box component="span" data-panel-hand-empty="" hidden={(state.hand ?? 0) > 0} sx={{ color: 'var(--studio-quiet)' }}>
                                            Empty hand
                                        </Box>
                                        <Box component="span" data-panel-hand-held="" hidden={(state.hand ?? 0) <= 0} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', '&[hidden]': { display: 'none' } }}>
                                            <Box component="span" data-panel-hand-count="" sx={{ fontFamily: MONO, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                                                {state.hand_limit !== undefined ? `${panelNum(state.hand ?? 0)} / ${panelNum(state.hand_limit)}` : panelNum(state.hand ?? 0)}
                                            </Box>
                                            {hand_items.map(ref => (
                                                <Box component="span" key={panelItemKey(ref)} data-panel-hand-item={panelItemKey(ref)} hidden={!(state.hand_item && sameItem(ref, state.hand_item))}>
                                                    <GameName id={ref} icon_size={15} in_sentence />
                                                </Box>
                                            ))}
                                        </Box>
                                    </Box>
                                ))}
                                {state.arm_angle !== undefined && section('Arm position', (
                                    <Box>
                                        <Typography data-panel-arm-phase="" variant="body2" sx={{ fontWeight: 700, fontSize: 12.5, color: 'var(--studio-title)' }}>
                                            {armPositionLabel(state.arm_angle)}
                                        </Typography>
                                        <Typography variant="caption" sx={{ color: 'var(--studio-quiet)', fontSize: 11.5 }}>
                                            Worked out from recorded pickups and drops.
                                        </Typography>
                                    </Box>
                                ))}
                            </>
                        )}

                        {state.entity_type === 'drill' && state.sink && (
                            <Typography variant="caption" component="div" sx={{ mt: 0.5, color: 'var(--studio-quiet)', fontSize: 12 }}>
                                Outputs into {panelRowLabel(state.sink, chests)}
                            </Typography>
                        )}

                        {state.craft !== undefined && section('Progress', (
                            <Box sx={{ display: 'grid', gap: 0.75 }}>
                                <Box>
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, mb: 0.25 }}>
                                        <span style={{ color: 'var(--studio-detail)' }}>Craft</span>
                                        <span data-panel-craft-val="" style={{ fontFamily: MONO, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)' }}>{`${panelNum(Math.max(0, Math.min(100, state.craft)))}%`}</span>
                                    </Box>
                                    <Box sx={{ height: 5, borderRadius: '2px', bgcolor: 'var(--studio-rule)', overflow: 'hidden' }}>
                                        <Box data-panel-craft-bar="" role="progressbar" aria-label="Craft progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0, Math.min(100, state.craft)))}
                                            style={{ width: `${Math.max(0, Math.min(100, state.craft))}%` }} sx={{ height: '100%', bgcolor: '#009E73' }} />
                                    </Box>
                                </Box>
                                {state.has_bonus && state.bonus !== undefined && (
                                    <Box>
                                        <Box sx={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, mb: 0.25 }}>
                                            <span style={{ color: 'var(--studio-detail)' }}>Productivity</span>
                                            <span data-panel-bonus-val="" style={{ fontFamily: MONO, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)' }}>{`${panelNum(Math.max(0, Math.min(100, state.bonus)))}%`}</span>
                                        </Box>
                                        <Box sx={{ height: 4, borderRadius: '2px', bgcolor: 'var(--studio-rule)', overflow: 'hidden' }}>
                                            <Box data-panel-bonus-bar="" role="progressbar" aria-label="Productivity progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0, Math.min(100, state.bonus)))}
                                                style={{ width: `${Math.max(0, Math.min(100, state.bonus))}%` }} sx={{ height: '100%', bgcolor: '#b678f5' }} />
                                        </Box>
                                    </Box>
                                )}
                                {state.produced !== undefined && (
                                    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontSize: 12 }}>
                                        <span style={{ color: 'var(--studio-detail)' }}>
                                            {state.output_count > 1 && state.produced_item
                                                ? `Made since tick 0 (${nameInSentence(itemLabel(state.produced_item))})`
                                                : 'Made since tick 0'}
                                        </span>
                                        <span data-panel-produced="" style={{ fontFamily: MONO, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)', flexShrink: 0 }}>{panelNum(state.produced)}</span>
                                    </Box>
                                )}
                                {state.pending !== undefined && (
                                    <Box data-panel-pending-row="" hidden={state.pending <= 0} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontSize: 12, '&[hidden]': { display: 'none' } }}>
                                        <span style={{ color: 'var(--studio-detail)' }}>
                                            {state.output_count > 1 && state.produced_item
                                                ? `Awaiting output room (${nameInSentence(itemLabel(state.produced_item))})`
                                                : 'Awaiting output room'}
                                        </span>
                                        <span data-panel-pending="" style={{ fontFamily: MONO, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-warning)', flexShrink: 0 }}>{panelNum(state.pending)}</span>
                                    </Box>
                                )}
                            </Box>
                        ))}

                        {state.inventory.length > 0 && section(state.entity_type === 'drill' ? 'Buffer' : 'Inventory', stockList(state.inventory))}
                        {state.fuel.length > 0 && section('Fuel', stockList(state.fuel))}

                        {state.note && (() => {
                            const has_above = state.state !== undefined || state.entity_type === 'inserter' || state.craft !== undefined || state.inventory.length > 0 || state.fuel.length > 0 || (state.entity_type === 'drill' && Boolean(state.sink));
                            return (
                                <Typography variant="caption" component="p" sx={{ ...(has_above && { mt: 1, pt: 1, borderTop: '1px solid var(--studio-rule)' }), m: 0, color: 'var(--studio-quiet)', fontSize: 11.5, lineHeight: 1.4 }}>
                                    {state.note}
                                </Typography>
                            );
                        })()}

                        {state.entity_type !== 'drill' && section('Events at this tick', (
                            <Fragment>
                                <Typography ref={events_empty_ref} data-panel-events-empty="" variant="caption" hidden={event_lines.length > 0} sx={{ color: 'var(--studio-quiet)', fontSize: 12 }}>
                                    No events at this tick
                                </Typography>
                                <Box component="ul" ref={events_ref} data-panel-events="" hidden={event_lines.length === 0} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.35, '&[hidden]': { display: 'none' } }} />
                            </Fragment>
                        ))}
                    </Box>
                )}
            </Box>
        </Box>
    );
}
