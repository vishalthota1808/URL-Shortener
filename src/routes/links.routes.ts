import { Router } from "express";
import { linkIdSchema, paramsSchema, urlSchema } from "../schemas/links.schema.js";
import { jwtMiddleware, optionalAuth } from "../middleware/authenticate.js";
import {
    createAliasLink,
    createShortLink,
    deleteLink,
    listLinks,
    resolveLink,
} from "../services/links.service.js";
import { enqueueClick } from "../services/clickQueue.service.js";
import { getLinkStats } from "../services/stats.service.js";

export const linksRouter = Router();

// Anonymous users can create generated links; a valid token records ownership.
linksRouter.post("/shorten", optionalAuth, async (req, res, next) => {
    //validate the original url
    const body = urlSchema.safeParse(req.body);
    if (!body.success) {
        return next(body.error);
    }
    //grab and validate the params [alias, expiry]
    const params = paramsSchema.safeParse(req.query);
    if (!params.success) {
        return next(params.error);
    }

    const userId = req.userId ?? null;
    const { alias, expiry } = params.data;

    try {
        if (alias) {
            if (!userId) {
                return res.status(401).json({ message: "Login required to use a custom alias" });
            }
            //we will use this alias as a short code and proceed
            const link = await createAliasLink(alias, body.data.url, userId, expiry); //does the necessary db oprs
            if (!link) { //ensures unique short code
                return res.status(409).json({ message: "alias already taken" });
            }
            return res.status(200).json({ alias: link.shortCode, short_url: link.shortUrl });
        }

        const link = await createShortLink(body.data.url, userId, expiry); //generate a code
        return res.status(200).json({ shortcode: link.shortCode, short_url: link.shortUrl });
    } catch (error) {
        return next(error);
    }
});

// The caller's own links.
linksRouter.get("/links", jwtMiddleware, async (req, res, next) => {
    try {
        const links = await listLinks(req.userId as string);
        return res.status(200).json({ links });
    } catch (error) {
        return next(error);
    }
});

// Delete one of the caller's links; someone else's id behaves like "not found".
linksRouter.delete("/links/:id", jwtMiddleware, async (req, res, next) => {
    const parsedId = linkIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
        return res.status(400).json({ message: "Invalid link id" });
    }

    try {
        const deleted = await deleteLink(parsedId.data, req.userId as string);
        if (!deleted) {
            return res.status(404).json({ message: "Link not found" });
        }
        return res.status(204).send();
    } catch (error) {
        return next(error);
    }
});

// Stats for one of the caller's links; someone else's id behaves like "not found".
linksRouter.get("/links/:id/stats", jwtMiddleware, async (req, res, next) => {
    const parsedId = linkIdSchema.safeParse(req.params.id);
    if (!parsedId.success) {
        return res.status(400).json({ message: "Invalid link id" });
    }

    try {
        const stats = await getLinkStats(parsedId.data, req.userId as string);
        if (!stats) {
            return res.status(404).json({ message: "Link not found" });
        }
        return res.status(200).json({ stats });
    } catch (error) {
        return next(error);
    }
});

//redirection: public, and registered last so it does not shadow the routes above.
linksRouter.get("/:code", async (req, res, next) => {
    const code = req.params.code;
    if (!code) {
        return res.status(404).json({ message: "No Corresponding URL exists" });
    }

    try {
        const result = await resolveLink(code); //validates the code..

        if (result.status === "not_found") {
            return res.status(404).json({ message: "No Corresponding URL exists" });
        }

        if (result.status === "expired") {
            return res.status(410).json({ message: "URL expired" });
        }

        // Analytics must never break the redirect: log and continue on failure.
        try {
            await enqueueClick( //validates and forms the clickJob and adds it to the existing queue[Redis List].
                result.linkId,
                req.get("referer") ?? null,
                req.get("user-agent") ?? null,
            );
        } catch (error) {
            console.error("Failed to record click", error); //if recordclick also fails
        }

        // 302 is intentional: a 301 would be cached and would break tracking,[Because 301 leads to browser cache, which breaks our analytics.]
        // expiry, and destination changes.
        return res.redirect(302, result.originalUrl);
    } catch (error) {
        return next(error);
    }
});
