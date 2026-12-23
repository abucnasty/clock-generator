import { useMemo, useState } from 'react';
import {
    DndContext,
    closestCenter,
    PointerSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    arrayMove,
    useSortable,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import DragIndicator from '@mui/icons-material/DragIndicator';
import { Box, Chip, Tooltip } from '@mui/material';
import type { Announcements } from '@dnd-kit/core';

const SILENT: Announcements = {
    onDragStart: () => undefined, onDragOver: () => undefined, onDragEnd: () => undefined, onDragCancel: () => undefined,
};

interface SortableListProps {
    /** Stable UUID keys for each item, in current order. */
    item_keys: string[];
    /** Called with the old and new array indices after a drag. */
    onReorder: (fromIndex: number, toIndex: number) => void;
    children: React.ReactNode;
}

/** Wraps a list of SortableItem children with @dnd-kit context. */
export function SortableList({ item_keys, onReorder, children }: SortableListProps) {
    const sensors = useSensors(
        useSensor(PointerSensor),
    );

    // Local ordered copy — updated synchronously on drag end so dnd-kit can
    // complete its drop animation before the parent re-renders with reassigned IDs.
    const [local_item_keys, setLocalItemKeys] = useState(item_keys);
    const [prev_item_keys, setPrevItemKeys] = useState(item_keys);

    // Moves and Undo also change the order from outside. Never commit stale sortable positions.
    if (item_keys !== prev_item_keys) {
        setPrevItemKeys(item_keys);
        if (item_keys.length !== local_item_keys.length || item_keys.some((key, i) => key !== local_item_keys[i])) setLocalItemKeys(item_keys);
    }

    function handleDragEnd(event: DragEndEvent) {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const from_index = local_item_keys.indexOf(active.id as string);
        const to_index = local_item_keys.indexOf(over.id as string);
        if (from_index !== -1 && to_index !== -1) {
            setLocalItemKeys(arrayMove(local_item_keys, from_index, to_index));
            onReorder(from_index, to_index);
        }
    }

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            accessibility={{ announcements: SILENT, restoreFocus: false }}
        >
            <SortableContext items={local_item_keys} strategy={verticalListSortingStrategy}>
                {children}
            </SortableContext>
        </DndContext>
    );
}

interface SortableItemProps {
    /** Stable UUID — used as the dnd-kit sortable ID. */
    stable_key: string;
    /** The entity's name shown in the row's chip, e.g. "Inserter 3". */
    label: string;
    display_label?: React.ReactNode;
    /** What the chip's picture stands for, shown on hover in place of the label ("Cryogenic plant, from Sidecar") */
    display_title?: string;
    /** Render prop: receives the composed drag-handle+ID element to place inside the row. */
    children: (dragHandle: React.ReactNode) => React.ReactNode;
}

/** Wraps a single row with sortable drag behaviour and injects a drag handle. */
export function SortableItem({ stable_key, label, display_label, display_title, children }: SortableItemProps) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: stable_key });

    const style: React.CSSProperties = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        position: 'relative',
        zIndex: isDragging ? 1 : undefined,
    };

    const drag_handle = useMemo(() => {
        // the chip passes the pointer through: a picture's tooltip goes on a span around it
        const chip = (title?: string) => <Chip
            label={display_label ?? label}
            aria-label={label}
            title={title}
            size="small"
            sx={{ minWidth: display_label ? 52 : 72, height: display_label ? 40 : undefined, bgcolor: display_label ? 'transparent' : undefined, '& .MuiChip-label': display_label ? { px: 0 } : undefined, fontSize: '0.7rem', pointerEvents: 'none' }}
        />;
        return (

        <Box
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                flexShrink: 0,
            }}
        >
            <Box
                {...attributes}
                {...listeners}
                tabIndex={-1}
                aria-hidden="true"
                data-row-drag=""
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    // a target of at least 24px, so a finger or a pointer can find it (WCAG 2.5.8)
                    width: 28,
                    height: 28,
                    color: 'text.secondary',
                    cursor: 'grab',
                    touchAction: 'none',
                    '&:active': { cursor: 'grabbing' },
                    '&:hover': { color: 'text.primary' },
                }}
            >
                <DragIndicator fontSize="small" />
            </Box>
            {/* at least as wide as "Inserter 99", so the rows of a card line up */}
            {display_title === undefined ? chip(label) : <Tooltip title={display_title} describeChild>
                <Box component="span" sx={{ display: 'inline-flex' }}>{chip()}</Box>
            </Tooltip>}
        </Box>
        );
    }, [attributes, listeners, label, display_label, display_title]);
    // Sortable context updates positions for the whole list; unchanged row contents can stay as they are.
    const content = useMemo(() => children(drag_handle), [children, drag_handle]);

    return (
        <div ref={setNodeRef} style={style} data-row-key={stable_key}>
            {content}
        </div>
    );
}
