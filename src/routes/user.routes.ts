import { Router } from "express";
import { jwtMiddleware } from "../middleware/authenticate.js";
import { getUserOverview } from "../services/stats.service.js";

export const userRouter = Router();

// High-level stats across all of the caller's links.
userRouter.get("/stats/overview", jwtMiddleware, async (req, res, next) => {
    try {
        const overview = await getUserOverview(req.userId as string);
        return res.status(200).json({ overview });
    } catch (error) {
        return next(error);
    }
});
