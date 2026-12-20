/** Node host entry: the native add-on, its sessions and the native search route. Browser and light entries never load it. */
export { ADDON_FILE, DATA_FILE, loadCore, openCoreJob, openNativeAttempt, openNativeSession, useNativeSimulator, type CoreBinding } from "./native";
