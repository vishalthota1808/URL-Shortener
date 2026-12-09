import { config } from "../config.js";

// Kept in its own module so services that never touch Redis can import it
// without pulling in the cache client as a side effect.
export function buildShortUrl(shortCode: string): string {
    return `http://localhost:${config.port}/${shortCode}`;
}
