/** A wake window (Wong sky blue), 6.81:1 */
export const WAKE_BAR_COLOR = '#56B4E9';
/** The outline of one window cycle, 4.67:1 */
export const WAKE_TRACK_COLOR = '#8c8c8c';
/**
 * In forced colours the browser would paint over the bars' backgrounds and they would vanish, so the chart keeps its
 * own painting (`forced-color-adjust: none`) in the system's colours: bars, stripes and tracks in CanvasText, the
 * selection in Highlight
 */
export const FORCED_COLORS = '@media (forced-colors: active)';
