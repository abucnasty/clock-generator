import type { Ref } from 'react';
import { BELT_PICKUP_LAYOUTS, BELT_PICKUP_LAYOUT_LABELS } from 'clock-generator/light';
import type { InserterFormData } from '../utils/configForm/formData';
import { OUT_OF_SCOPE_PICKUP_SCOPE, OUT_OF_SCOPE_PICKUPS, pickupTypeOf, unsupportedPickupOf, withPickupType } from '../utils/pickupGeometry';
import { SelectField } from '@/controls/SelectField';

const FRONT_END_SUPPLY = { kept_fed: 'Full and kept fed', moving: 'Under-fed and moving', drained: 'Draining' };
const SUPPLY_OPTIONS = ['kept_fed', 'moving', 'drained'] as const;

export function PickupTypeSelect({ source, onChange, entity_label, compact = false, input_ref }: {
    input_ref?: Ref<HTMLInputElement>;
    source: InserterFormData['source'];
    onChange: (source: InserterFormData['source']) => void;
    entity_label: string;
    compact?: boolean;
}) {
    if (source.type !== 'belt') return null;
    // An out-of-scope pickup stays disabled as unverified, and says why no recapture makes it supported
    const out_of_scope = unsupportedPickupOf(source);
    const pickup = pickupTypeOf(source);
    const options = pickup === 'unverified' || pickup === 'underground' ? [pickup, ...BELT_PICKUP_LAYOUTS] : BELT_PICKUP_LAYOUTS;
    return <><SelectField label="Picks up from" input_ref={input_ref}
        value={pickup} options={options} field_disabled={pickup === 'unverified'} fullWidth={!compact} sx={compact ? { width: 250, flexShrink: 0 } : undefined}
        helper_text={out_of_scope ? `This imported pickup is not supported. ${OUT_OF_SCOPE_PICKUPS[out_of_scope].detail} ${OUT_OF_SCOPE_PICKUP_SCOPE}`
            : pickup === 'unverified' ? 'This imported pickup is unverified. A supported capture is required; choosing a default cannot classify it.'
            : compact ? undefined
            : 'Straight belt is the default. Choose the belt shape and pickup approach. A pasted blueprint sets supported pickups for you.'}
        input_aria_label={`Picks up from, ${entity_label}`} disabled={value => value === 'underground'}
        render={value => value === 'underground' ? 'Choose underground layout' : value === 'unverified'
            ? out_of_scope ? `Not supported: ${OUT_OF_SCOPE_PICKUPS[out_of_scope].label}` : 'Unverified capture'
            : BELT_PICKUP_LAYOUT_LABELS[value]}
        onChange={value => { if (value !== 'unverified' && value !== 'underground') onChange(withPickupType(source, value)); }} />
    {pickup === 'front-straight-end' && <SelectField label="Front-end supply"
        value={source.front_end_supply ?? ''} fullWidth={!compact} sx={compact ? { width: 185, flexShrink: 0 } : undefined}
        input_aria_label={`Front-end supply, ${entity_label}`} options={SUPPLY_OPTIONS} render={value => value ? FRONT_END_SUPPLY[value] : ''}
        onChange={value => { if (value) onChange({ ...source, front_end_supply: value }); }} />}</>;
}
