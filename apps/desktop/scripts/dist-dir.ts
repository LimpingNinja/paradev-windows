import { dirname, normalize } from "node:path";
import { main } from "../package.json";

const defaultDistDir = normalize(dirname(main)).split(/\/|\\/g)[0];

/**
 * Where electron-vite and electron-builder read and write the app output.
 * DESKTOP_DIST_DIR isolates a packaging run from a dev server using dist.
 */
export const distDirName = process.env.DESKTOP_DIST_DIR?.trim() || defaultDistDir;
