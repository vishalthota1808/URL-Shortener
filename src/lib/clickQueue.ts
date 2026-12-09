// Redis list producer for click events. It has its own Redis connection so a
// Redis outage fails fast and the caller can fall back to a synchronous write.
//
// Transport: RPUSH clicks:queue <json>. The worker pops with BLMPOP.

import { Redis } from "ioredis";
import { config } from "../config.js";

export const CLICKS_QUEUE_KEY = "clicks:queue";

export interface ClickJobData {
    linkId: string;
    referrer: string | null;
    userAgent: string | null;
    clickedAt: number;
}

let producer: Redis | null = null;

// Created lazily: when the queue is disabled (tests), no connection is opened.
function getProducer(): Redis {
    if (producer) {
        return producer;
    }

    const client = new Redis(config.redis.url, {
        maxRetriesPerRequest: 1, // fail fast instead of retrying forever
        enableOfflineQueue: false, // reject while disconnected, never hang
        connectTimeout: 1000,
    });
    client.on("error", (error) => {
        console.error(
            "Click queue Redis error:",
            error.message || "connection failed",
        );
    });

    producer = client;
    return client;
}

export async function enqueueClickJob(data: ClickJobData): Promise<void> {
    const client = getProducer();

    // Do not let a command wait for a connection: skip the queue and let the
    // caller fall back to Postgres instead.
    if (client.status !== "ready") {
        throw new Error("Click queue Redis is not ready");
    }

    await client.rpush(CLICKS_QUEUE_KEY, JSON.stringify(data)); //add the clickJob to the existing queue from right.
}

export async function queueDepth(): Promise<number> {
    try {
        return await getProducer().llen(CLICKS_QUEUE_KEY);
    } catch {
        return 0; // monitoring must never break a request
    }
}

// Tests (and anything that wants a deterministic first push) can wait for the
// connection instead of racing it. Requests keep failing fast: while the client
// is still connecting, enqueueClickJob throws and the caller uses Postgres.
export async function waitForClickQueue(timeoutMs = 3000): Promise<void> {
    const client = getProducer();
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
            reject(new Error("Click queue Redis not ready (is it running?)"));
        }, timeoutMs);

        client.once("ready", onReady);
    });
}

export async function closeClickQueue(): Promise<void> {
    if (producer) {
        // disconnect() is safe even when Redis is offline; quit() can reject.
        producer.disconnect();
        producer = null;
    }
}
