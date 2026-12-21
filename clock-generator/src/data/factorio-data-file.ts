import fs from "fs";
import { DATA_FILE, useNativeSimulator } from "../node";
import { FactorioData } from "./factorio-data-types";
import { FactorioDataService } from "./factorio-data-service";
import { parseBundledData } from "./bundled-data";

/**
 * The game data in resources/, the same file the native core opens. Importing this module makes FactorioDataService
 * read it on first use; the browser entry leaves it out and initializes the service with fetched data instead.
 */
function readFactorioDataFile(): FactorioData {
    return parseBundledData(fs.readFileSync(DATA_FILE, "utf-8"));
}

FactorioDataService.setDefaultSource(readFactorioDataFile, useNativeSimulator());
