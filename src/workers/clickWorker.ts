// Separate process that pops click batches from Redis and writes them to
// Postgres. Run with: npm run worker (dev) or npm run worker:start (built).

import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import {
    closeClickConsumer,
    waitForClickConsumer,
} from "../lib/clickConsumer.js";
import { CLICKS_QUEUE_KEY } from "../lib/clickQueue.js";
import {
    drainOnce,
    type DrainResult,
} from "../services/clickDrain.service.js";

// How long to pause after a Redis or database failure, so a broken dependency
// cannot spin the worker at full speed.
const BACKOFF_MS = 1000;

let stopping = false;
let inFlight: Promise<DrainResult> | null = null;

async function run(): Promise<void> {
    console.log(
        `Click worker listening on "${CLICKS_QUEUE_KEY}": batches of ${config.clickQueue.batchSize}, block ${config.clickQueue.blockMs}ms`,
    );

    // Connect once up front so the first BLMPOP does not fail while the socket
    // is still being established. If Redis is down, the loop retries anyway.
    await waitForClickConsumer().catch((error: unknown) => {
        console.error("Click worker could not connect yet:", error);
    });

    while (!stopping) {
        try {
            inFlight = drainOnce();
            const result = await inFlight;

            if (result.requeued) {
                await sleep(BACKOFF_MS);
            }
        } catch (error) {
            if (stopping) {
                break;
            }
            console.error("Click worker error:", error);
            await sleep(BACKOFF_MS);
        } finally {
            inFlight = null;
        }
    }
}

async function shutdown(signal: string): Promise<void> {
    if (stopping) {
        return;
    }
    stopping = true;

    console.log(`${signal} received, closing click worker`);
    if (inFlight) {
        // Bounded by the BLMPOP block time (CLICK_QUEUE_BLOCK_MS).
        await inFlight.catch(() => undefined);
    }
    closeClickConsumer();
    await pool.end();
    process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

run().catch((error) => {
    console.error("Click worker stopped unexpectedly:", error);
    process.exitCode = 1;
});
