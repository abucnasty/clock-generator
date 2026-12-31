import type { ComponentProps } from 'react';
import { NumberField } from './NumberField';

type CraftingNumberProps = Pick<ComponentProps<typeof NumberField>,
    'label' | 'value' | 'defaultValue' | 'placeholder' | 'input_aria_label' | 'described_by' | 'draft' | 'problem' | 'sx' | 'onValueChange' | 'onValueCommitted'>;

/** Speed inputs share a tenth-step. Values read from blueprints may be smaller than the editor minimum. */
export function CraftingSpeedField({ label = 'Crafting Speed', imported = false, ...props }: CraftingNumberProps & { imported?: boolean }) {
    return <NumberField label={label} min={imported ? 0 : 0.01} step={0.1} size="small" {...props} />;
}

export function ProductivityField({ label = 'Productivity (%)', step = 1, ...props }: CraftingNumberProps & { step?: number }) {
    return <NumberField label={label} min={0} step={step} size="small" {...props} />;
}
