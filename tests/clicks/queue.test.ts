import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import {
    closeClickConsumer,
    popClickBatch,
    waitForClickConsumer,
} from "../src/lib/clickConsumer.js";
import {
    closeClickQueue,
    enqueueClickJob,
    queueDepth,
    waitForClickQueue,
    type ClickJobData,
} from "../src/lib/clickQueue.js";
import {
    drainOnce,
    type ClickWriter,
} from "../src/services/clickDrain.service.js";
import { writeClickBatch } from "../src/services/stats.service.js";

async function createLink(shortCode: string): Promise<string> {
    const result = await pool.query(
        "INSERT INTO links (short_code, original_url) VALUES ($1, $2) RETURNING id",
        [shortCode, "https://example.com/target"],
    );
    return result.rows[0].id as string;
}

function click(
    linkId: string,
    overrides: Partial<ClickJobData> = {},
): ClickJobData {
    return {
        linkId,
        referrer: null,
        userAgent: null,
        clickedAt: Date.now(),
        ...overrides,
    };
}

// These clients are separate from the cache client, so close them or vitest
// will wait for the open handles.
beforeAll(async () => {
    // The suite already proves Redis is reachable; this waits for the queue's
    // own two connections to finish connecting before the first command.
    await Promise.all([waitForClickQueue(), waitForClickConsumer()]);
});

afterAll(async () => {
    await closeClickQueue();
    closeClickConsumer();
});

describe("click list transport", () => {
    it("pushes a click and pops it back", async () => {
        const linkId = await createLink("list-roundtrip");
        const event = click(linkId, {
            referrer: "https://ref.example",
            userAgent: "ua",
            clickedAt: 1_700_000_000_000,
        });

        await enqueueClickJob(event);
        expect(await queueDepth()).toBe(1);

        const popped = await popClickBatch({ count: 10, blockMs: 10 });
        expect(popped).toEqual([event]);
        expect(await queueDepth()).toBe(0);
    });

    it("drains a batch into clicks and click_count", async () => {
        const linkId = await createLink("list-drain");

        await enqueueClickJob(click(linkId));
        await enqueueClickJob(click(linkId));
        await enqueueClickJob(click(linkId));

        const result = await drainOnce();
        expect(result.written).toBe(3);
        expect(result.requeued).toBe(false);

        const clicks = await pool.query(
            "SELECT COUNT(*)::int AS count FROM clicks WHERE link_id = $1",
            [linkId],
        );
        expect(clicks.rows[0].count).toBe(3);

        const link = await pool.query(
            "SELECT click_count FROM links WHERE id = $1",
            [linkId],
        );
        expect(Number(link.rows[0].click_count)).toBe(3);
    });

    it("writes a partial batch instead of waiting for it to fill", async () => {
        const linkId = await createLink("list-partial");
        await enqueueClickJob(click(linkId));

        expect((await drainOnce()).written).toBe(1);
    });

    it("does nothing when the list is empty", async () => {
        const result = await drainOnce();
        expect(result.written).toBe(0);
        expect(result.requeued).toBe(false);
    });

    it("skips malformed payloads", async () => {
        const linkId = await createLink("list-malformed");
        await enqueueClickJob(click(linkId));

        // Push one invalid payload behind the valid one.
        const { redis } = await import("../src/lib/cache.js");
        await redis.rpush("clicks:queue", "{not-json");

        const popped = await popClickBatch({ count: 10, blockMs: 10 });
        expect(popped).toHaveLength(1);
        expect(popped[0]?.linkId).toBe(linkId);
        expect(await queueDepth()).toBe(0);
    });

    it("re-queues a batch when the write fails, then retries it", async () => {
        const linkId = await createLink("list-retry");
        await enqueueClickJob(click(linkId));

        let attempts = 0;
        const flaky: ClickWriter = async (clicks) => {
            attempts += 1;
            if (attempts === 1) {
                throw new Error("write failed");
            }
            await writeClickBatch(clicks);
        };

        const failed = await drainOnce(flaky);
        expect(failed.written).toBe(0);
        expect(failed.requeued).toBe(true);
        expect(await queueDepth()).toBe(1);

        const retried = await drainOnce(flaky);
        expect(retried.written).toBe(1);
        expect(await queueDepth()).toBe(0);
    });
});
