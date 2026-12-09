// Redis list consumer for the click worker. This connection is separate from
// the producer because BLMPOP is a blocking command.
//
// At-most-once: a popped batch is gone from Redis. If the process crashes
// before writeClickBatch() commits, at most one batch (<= batch size) is lost.

import { Redis } from "ioredis";
import { config } from "../config.js";
import { CLICKS_QUEUE_KEY, type ClickJobData } from "./clickQueue.js";

export interface PopClickOptions {
    count: number;
    blockMs: number;
}

let consumer: Redis | null = null;

function getConsumer(): Redis { //preparing a new connection to Redis if it doesn't exist already.
    if (consumer) {
        return consumer;
    }

    const client = new Redis(config.redis.url, {
        maxRetriesPerRequest: null, // blocking commands may wait indefinitely
        enableOfflineQueue: false, // fail fast so the worker loop can back off
        connectTimeout: 1000,
    });
    client.on("error", (error) => {
        console.error(
            "Click consumer Redis error:",
            error.message || "connection failed",
        );
    });

    consumer = client;
    return client;
}

function parseClick(raw: string): ClickJobData | null { //validates the click data and returns a ClickJobData object if valid, otherwise returns null.
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) {
            return null;
        }

        const candidate = parsed as Record<string, unknown>;
        if (typeof candidate.linkId !== "string") {
            return null;
        }
        if (typeof candidate.clickedAt !== "number") {
            return null;
        }

        const referrer = candidate.referrer;
        const userAgent = candidate.userAgent;
        if (referrer !== null && typeof referrer !== "string") {
            return null;
        }
        if (userAgent !== null && typeof userAgent !== "string") {
            return null;
        }

        return {
            linkId: candidate.linkId,
            referrer,
            userAgent,
            clickedAt: candidate.clickedAt,
        };
    } catch {
        return null;
    }
}

export async function popClickBatch(
    options: PopClickOptions,
): Promise<ClickJobData[]> {
    const blockSeconds = Math.max(options.blockMs / 1000, 0.001);
    const result = await getConsumer().blmpop( //main function that pops a batch of clicks from the Redis list using the BLMPOP command.
        blockSeconds, //maximum seconds to wait if queue is empty.
        1, //parameter to specify the number of keys that are provided next.
        CLICKS_QUEUE_KEY,
        "LEFT",
        "COUNT",
        options.count,
    );

    if (!result) {
        return [];
    }

    const [, members] = result;
    const clicks: ClickJobData[] = [];
    for (const raw of members) { //validate each and check for malformed.
        const click = parseClick(raw); 
        if (click) {
            clicks.push(click);
        } else {
            console.error(
                "Skipping malformed click payload:",
                raw.slice(0, 200),
            );
        }
    }

    return clicks;
}

export async function requeueClicks(clicks: ClickJobData[]): Promise<void> {
    if (clicks.length === 0) {
        return;
    }
    //readding the clicks again into the queue.
    await getConsumer().rpush(
        CLICKS_QUEUE_KEY,
        ...clicks.map((click) => JSON.stringify(click)),
    );
}

export function closeClickConsumer(): void {
    if (consumer) {
        consumer.disconnect();
        consumer = null;
    }
}

// Same idea as waitForClickQueue(): the worker loop retries on its own, but
// tests want a deterministic start instead of racing the first BLMPOP.
export async function waitForClickConsumer(timeoutMs = 3000): Promise<void> {
    const client = getConsumer();
    if (client.status === "ready") {
        return;
    }

    await new Promise<void>((resolve, reject) => {
        const onReady = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            client.removeListener("ready", onReady);
            reject(new Error("Click consumer Redis not ready (is it running?)"));
        }, timeoutMs);

        client.once("ready", onReady);
    });
}
