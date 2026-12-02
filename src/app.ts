import express, { type NextFunction } from "express";
import { validate, ZodError } from "zod";
import { URLSchema } from "./schemas/url.schema.js";
import { pool } from "./db/pool.js";

export const app = express();
app.use(express.json());

function errorHandler(err: any, req:express.Request, res: express.Response, next: NextFunction){
    if(err instanceof ZodError){
        res.status(400).json({error: "Validation error"});
    }
    else if(err.message === "URL size limit exceded!"){
        res.status(400).json({error: err.message})
    }
    else{
        res.status(500).json({error: err.message})
    }
    next();
}

function endpointHandler(req:express.Request, res: express.Response, next: NextFunction){
     res.status(404).json({ error: "404 Not found" });
     next();
}


app.post("/shorten",async (req, res, next) => {
    const parsed = URLSchema.safeParse(req.body);
    if(!parsed.success){
        return next(parsed.error);
    }
    const url = parsed.data.url;
    console.log(url);
    if(url.length > 2048){
        return next("Url size limit exceded!")
    }
    //generate short code
    const shortcode = "abldefg"; 
    try{
        const result = await pool.query(`INSERT INTO links (short_code, original_url) VALUES ($1, $2) RETURNING id`, [shortcode, url]);
        console.log("database id:", result.rows[0]);
        res.status(200).json({shortcode: shortcode, short_url: `https://miniurl/${shortcode}`});
    }
    catch(err){
        next(err);
    }

})

app.use(endpointHandler)
app.use(errorHandler)

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});

