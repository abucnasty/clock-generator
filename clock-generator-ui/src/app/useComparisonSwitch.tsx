import CompareArrows from '@mui/icons-material/CompareArrows';
import { useCallback, useMemo, useState } from 'react';
import { COMPARISON_TEXT } from '@/features/comparison';
import type { ToolsMenuItem } from '@/features/import';
import { IS_PREVIEW_BUILD } from '@/utils/previewBuild';

const NO_ITEMS: ToolsMenuItem[] = [];

/** ⋮ > Compare with Backward Scheduling, on previews only: off on every visit. On, it shows Results, where the card is. */
export function useComparisonSwitch(showResults: () => void) {
    const [is_on, setOn] = useState(false);
    const [is_comparing, setComparing] = useState(false);
    const toggle = useCallback(() => {
        setOn(!is_on);
        if (!is_on) showResults();
    }, [is_on, showResults]);
    const menu_items = useMemo<ToolsMenuItem[]>(() => IS_PREVIEW_BUILD ? [{
        key: 'comparison', label: COMPARISON_TEXT.menuItem, icon: <CompareArrows fontSize="small" />, checked: is_on, onClick: toggle,
    }] : NO_ITEMS, [is_on, toggle]);
    return { is_on, is_comparing, setComparing, menu_items };
}
