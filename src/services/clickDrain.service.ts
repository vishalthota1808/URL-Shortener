// Pops one batch from the Redis list and writes it to Postgres. Kept separate
// from the worker process entry so it can be tested without signals or a loop.

import { config } from "../config.js";
import { popClickBatch, requeueClicks } from "../lib/clickConsumer.js";
import type { ClickJobData } from "../lib/clickQueue.js";
import { writeClickBatch } from "./stats.service.js";

export type ClickWriter = (clicks: ClickJobData[]) => Promise<void>; //function that accepts an array of clickJobData.

export interface DrainResult {
    written: number;
    // True when the batch could not be written and was pushed back. The caller
    // must back off, otherwise a failing database turns the worker into a hot
    // loop: pop -> fail -> re-push -> pop again, as fast as Redis allows.
    requeued: boolean;
}

export async function drainOnce(
    write: ClickWriter = writeClickBatch,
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
