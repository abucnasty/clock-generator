import type { ComponentProps } from 'react';
import { NumberField } from '@/controls/NumberField';

export function StackSizeField({ defer_validation = false, ...props }: Omit<ComponentProps<typeof NumberField>, 'label' | 'step' | 'size' | 'whole'> & {
    defer_validation?: boolean;
}) {
    return <NumberField label="Stack size" step={1} size="small" whole={!defer_validation} {...props} />;
}
