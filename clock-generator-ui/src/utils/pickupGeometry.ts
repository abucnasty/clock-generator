import { pickupLengthForLayout, type BeltPickupLayout } from 'clock-generator/light';
import type { InserterFormData } from './configForm/formData';

type PickupType = BeltPickupLayout;
type Source = InserterFormData['source'];
type Capture = Source['pickup_capture'];

/** A capture that cannot drive generation: recorded as unsupported or unclassified, or an old underground declaration */
const isUnverified = (capture: Capture) => capture !== undefined
    && (capture.status !== 'supported' || (capture.model_version === 1 && capture.entity_type === 'underground-belt'));

export function pickupTypeOf(source: Source): PickupType | 'underground' | 'unverified' {
    if (isUnverified(source.pickup_capture)) return 'unverified';
    return source.pickup_layout ?? (source.pickup_length === 0.5 ? 'underground' : 'side-straight');
}

/** A pickup that the clock generator leaves out on purpose, by the reason its capture gives */
type OutOfScopePickup = 'splitter' | 'side-loaded';

/** How an out-of-scope pickup is named, and what makes it one */
export const OUT_OF_SCOPE_PICKUPS: Readonly<Record<OutOfScopePickup, { label: string; detail: string }>> = {
    'splitter': { label: 'splitter', detail: 'Its pickup tile is a splitter.' },
    'side-loaded': { label: 'side-loaded belt', detail: 'Another belt side-loads onto its pickup tile.' },
};

/** Why no update of Sidecar or recapture makes an out-of-scope pickup supported, and what to build instead */
export const OUT_OF_SCOPE_PICKUP_SCOPE = 'Splitters and side-loaded belt tiles are out of scope.'
    + ' Use a supported straight belt, bend or underground pickup.'
    + ' Rebuild the pickup as one of these, then paste the blueprint again.';

/**
 * The out-of-scope pickup an imported capture records, or null. Only the reasons that the engine refuses as out of
 * scope count; any other unsupported capture stays unverified.
 */
export function unsupportedPickupOf(source: { pickup_capture?: Capture }): OutOfScopePickup | null {
    const capture = source.pickup_capture;
    if (capture?.status !== 'unsupported') return null;
    const reason = capture.reason;
    return reason === 'splitter' || reason === 'side-loaded' ? reason : null;
}

export const isFrontPickup = (source: Source) => source.type === 'belt' && pickupTypeOf(source) === 'front-straight-end';

/** What a front pickup can change of a source */
const PICKUP_FIELDS = ['pickup_length', 'pickup_layout', 'near_lane', 'pickup_lane_lines', 'pickup_capture'] as const;

/** The source with its pickup kept beside it, before a front pickup changes more of it than its type */
export function rememberingPickup(source: Source): Source {
    if (source._before_front) return source;
    const before = Object.fromEntries(PICKUP_FIELDS.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
    return { ...source, _before_front: before };
}

/** The source with the pickup it had before the front pickup. A field that is not kept there was not set */
function withRememberedPickup({ _before_front, ...source }: Source): Source {
    for (const key of PICKUP_FIELDS) delete source[key];
    return { ...source, ..._before_front };
}

/** Whether a bend chosen in the form has no mapping yet: its belt's two lanes then lie on its two transport lines, lane 1 on line 1 */
const needsDefaultLines = (source: Source) => !source.pickup_capture && source.pickup_layout?.startsWith('bend-')
    && source.pickup_layout !== 'bend-right-upstream' && source.pickup_lane_lines === undefined;

export function withPickupType(source: Source, type: PickupType): Source {
    if (source.type !== 'belt' || pickupTypeOf(source) === 'unverified') return source;
    if (type === 'front-straight-end') {
        const loses_fields = source.near_lane === undefined || source.pickup_lane_lines !== undefined || source.pickup_capture !== undefined;
        if (!isFrontPickup(source) && loses_fields) source = rememberingPickup(source);
    } else if (source._before_front) {
        return withPickupType(withRememberedPickup(source), type);
    }
    const length = pickupLengthForLayout(type);
    // The upstream pickup of a right bend runs without a mapping. The one that another bend choice wrote goes, a captured one stays.
    const by_form = type === 'bend-right-upstream' && pickupTypeOf(source) !== type && source.pickup_capture === undefined
        && source.pickup_lane_lines?.[0] === 1 && source.pickup_lane_lines[1] === 2;
    const mapped = type.startsWith('bend-') && source.pickup_lane_lines !== undefined && !by_form;
    const preferred: 1 | 2 = mapped && source.pickup_lane_lines?.[1] === 1 ? 2 : 1;
    const updated = { ...source, pickup_length: length, pickup_layout: type,
        ...(type.startsWith('bend-') && { near_lane: preferred }),
        // the engine needs the lane of a front pickup
        ...(type === 'front-straight-end' && { near_lane: source.near_lane ?? 1 }) };
    if (!mapped) delete updated.pickup_lane_lines;
    // A deliberate geometry edit becomes a manual configuration, not a new physical capture.
    if (pickupTypeOf(source) !== type || updated.near_lane !== source.near_lane) delete updated.pickup_capture;
    if (type !== 'front-straight-end') delete updated.front_end_supply;
    if (needsDefaultLines(updated)) updated.pickup_lane_lines = [1, 2];
    return updated;
}

/** Make the UI's straight-belt default explicit for generation and export, including older saved forms. */
export function withDefaultPickupType(source: Source, belt_listed = false): Source {
    if (source.type !== 'belt') return source;
    const length = source.pickup_length ?? (source.pickup_layout ? pickupLengthForLayout(source.pickup_layout) : 1);
    if (needsDefaultLines(source) && belt_listed) {
        return { ...source, pickup_length: length, near_lane: 1, pickup_lane_lines: [1, 2] };
    }
    return source.pickup_length === undefined ? { ...source, pickup_length: length } : source;
}

export interface PickupBuild {
    inserters: readonly { id?: number; source: { type: string; id?: number; pickup_length?: number; pickup_layout?: BeltPickupLayout; pickup_capture?: Source['pickup_capture'] } }[];
}

export function pickupGeometryOf(build: PickupBuild) {
    const inputs = build.inserters.map((inserter, index) => ({ id: inserter.id ?? index + 1, source: inserter.source }))
        .filter(inserter => inserter.source.type === 'belt');
    const unverified = inputs.filter(inserter => isUnverified(inserter.source.pickup_capture)).map(i => i.id);
    // Out of scope: a subset of the unverified pickups, which no recapture makes supported
    const unsupported = inputs.filter(inserter => unsupportedPickupOf(inserter.source) !== null).map(i => i.id);
    const missing = inputs.filter(({source}) => source.pickup_layout
        ? source.pickup_length !== pickupLengthForLayout(source.pickup_layout)
        : source.pickup_length !== 1).map(i => i.id);
    return { total: inputs.length, known: inputs.filter(i => !missing.includes(i.id) && !unverified.includes(i.id)).length, missing, unverified, unsupported };
}
