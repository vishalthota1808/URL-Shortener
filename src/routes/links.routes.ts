import { Router } from "express";
import { paramsSchema, urlSchema } from "../schemas/links.schema.js";
import { createAliasLink, createShortLink, resolveLink } from "../services/links.service.js";

export const linksRouter = Router();

linksRouter.post("/shorten", async (req, res, next) => {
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

    const { alias, expiry } = params.data;

    try {
        if (alias) {
            //we will use this alias as a short code and proceed
            const link = await createAliasLink(alias, body.data.url, expiry); //does the necessary db oprs
            if (!link) { //ensures unique short code
                return res.status(409).json({ message: "alias already taken" });
            }
            return res.status(200).json({ alias: link.shortCode, short_url: link.shortUrl });
        }

        const link = await createShortLink(body.data.url, expiry); //generate a code
        return res.status(200).json({ shortcode: link.shortCode, short_url: link.shortUrl });
    } catch (error) {
        return next(error);
    }
});
//redirection:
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

        // 302 is intentional: a 301 would be cached and would break tracking,
        // expiry, and destination changes.
        return res.redirect(302, result.originalUrl);
    } catch (error) {
        return next(error);
    }
});
