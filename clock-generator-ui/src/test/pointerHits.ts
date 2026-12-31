/** What lies under the pointer, which happy-dom cannot tell: the picture, or `cover` where a test lays something over it */
export function pointerHits(cover: Element | null = null) {
    document.elementFromPoint = () => cover ?? document.querySelector('[data-route-surface]');
}
