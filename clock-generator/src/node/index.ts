/** Node host entry: the native add-on, its sessions, the native search route and the version file beside the game data. Browser and light entries never load it. */
export { dataVersionText } from "./data-version";
export { ADDON_FILE, DATA_FILE, loadCore, openCoreJob, openNativeAttempt, openNativeSession, useNativeSimulator, type CoreBinding } from "./native";
