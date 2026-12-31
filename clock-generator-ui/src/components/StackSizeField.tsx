import type { ComponentProps } from 'react';
import { NumberField } from '@/controls/NumberField';

export function StackSizeField({ defer_validation = false, label = 'Stack size', ...props }: Omit<ComponentProps<typeof NumberField>, 'label' | 'step' | 'size' | 'whole'> & {
    defer_validation?: boolean;
    label?: string;
}) {
    return <NumberField label={label} step={1} size="small" whole={!defer_validation} {...props} />;
}
