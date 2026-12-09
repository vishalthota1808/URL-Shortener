// Producer-side service: enqueue a click, or write it synchronously when the
// queue is disabled or Redis is unavailable.

import { config } from "../config.js";
import { enqueueClickJob, type ClickJobData } from "../lib/clickQueue.js";
import { recordClick } from "./stats.service.js";

export async function enqueueClick(
    linkId: string,
    referrer: string | null,
    userAgent: string | null,
): Promise<void> {
    // Queue off: behave exactly like today.
    if (!config.clickQueue.enabled) {
        await recordClick(linkId, referrer, userAgent);
        return;
    }

    const event: ClickJobData = {
        linkId,
        referrer,
        userAgent,
        clickedAt: Date.now(),
    };

    try {
        await enqueueClickJob(event);
    } catch (error) {
        // Redis is down or the push failed: keep analytics working.
        console.error(
            "Failed to enqueue click; falling back to Postgres:",
            error,
        );
        await recordClick(linkId, referrer, userAgent);
    }
}
