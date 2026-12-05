import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import { linksRouter } from "./routes/links.routes.js";

//these are just two middlware functions...
function notFoundHandler(_req: Request, res: Response) {
    res.status(404).json({ error: "404 Not found" });
}

function errorHandler(error: any, _req: Request, res: Response, _next: NextFunction) {
    if (error?.type === "entity.parse.failed") {
        return res.status(400).json({ error: "Invalid json" });
    }

    if (error instanceof ZodError) {
        return res.status(400).json({ error: "Validation error" });
    }

    if (error?.message === "Max Attempts Reached!!") {
        return res.status(500).json({ error: error.message });
    }

    console.error(error);
    return res.status(500).json({ error: "Internal server error" });
}

export const app = express();

app.use(express.json());
app.use(linksRouter); //separate router.
app.use(notFoundHandler);
app.use(errorHandler);
