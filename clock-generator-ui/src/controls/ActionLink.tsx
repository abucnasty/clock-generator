import { Link, type LinkProps } from '@mui/material';
import { TOUCH_TARGET_PX, useTouchTargets } from './touchTargetState';

/**
 * A link button that stands alone rather than inside a sentence.
 * Inside `TouchTargets`, below `md` (900 px), it keeps a 40 px minimum touch height;
 * at `md` and wider, and outside `TouchTargets`, it matches a plain `Link`.
 */
export function ActionLink({ sx, ...props }: Omit<LinkProps<'button'>, 'component' | 'type'>) {
    const touch = useTouchTargets();
    return (
        <Link
            component="button"
            type="button"
            {...props}
            sx={[
                ...(touch ? [
                    (theme: { breakpoints: { down: (key: 'md') => string } }) => ({
                        [theme.breakpoints.down('md')]: {
                            display: 'inline-flex',
                            alignItems: 'center',
                            minHeight: TOUCH_TARGET_PX,
                        },
                    }),
                ] : []),
                ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
            ]}
        />
    );
}
