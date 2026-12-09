// Pops one batch from the Redis list and writes it to Postgres. Kept separate
// from the worker process entry so it can be tested without signals or a loop.

import { config } from "../config.js";
import { popClickBatch, requeueClicks } from "../lib/clickConsumer.js";
import type { ClickJobData } from "../lib/clickQueue.js";
import { writeClickBatch } from "./stats.service.js";

export type ClickWriter = (clicks: ClickJobData[]) => Promise<void>; // any function that accepts an array of clickJobData and performs necessary operations.

export interface DrainResult {
    written: number;
    requeued: boolean;
}

export async function drainOnce( //main function used by the worker. accepts the clickWriter function.
    write: ClickWriter = writeClickBatch, //writeclickBatch efficiently writes a batch of clicks to Postgres.
): Promise<DrainResult> {
    const clicks = await popClickBatch({
        count: config.clickQueue.batchSize,
        blockMs: config.clickQueue.blockMs,
    }); //prepares a batch of clicks.

    if (clicks.length === 0) {
        return { written: 0, requeued: false };
    }

    try {
        await write(clicks); //main function that writes the batch of clicks to Postgres.
        return { written: clicks.length, requeued: false };
    } catch (error) {
        console.error(
            `Failed to write ${clicks.length} clicks; re-queueing the batch:`,
            error,
        );
        try {
            // Pushed to the tail, so a failed batch lands behind newer clicks.
            // Click order is not significant, so this is fine.
            await requeueClicks(clicks); //if write fails, requeue the batch of clicks back to Redis.
            return { written: 0, requeued: true };
        } catch (requeueError) {
            console.error(
                `Failed to re-queue ${clicks.length} clicks; dropping them:`,
                requeueError,
            );
            return { written: 0, requeued: false };
        }
    }
}
