import type { StorageLike } from '@/utils/buildLibrary';

/** The page's localStorage, reached only inside the calls: in some browsers merely reading `localStorage` throws */
export const page_local: StorageLike = {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
    key: (i) => window.localStorage.key(i),
    get length() {
        return window.localStorage.length;
    },
};

export const page_session: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (key) => window.sessionStorage.getItem(key),
    setItem: (key, value) => window.sessionStorage.setItem(key, value),
};
