import express, { type NextFunction } from "express";
import { partialRecord, validate, ZodError } from "zod";
import { URLSchema } from "./schemas/url.schema.js";
import {codeSchema} from "./schemas/code.schema.js"
import { pool } from "./db/pool.js";
import { codeGenerate } from "./utilities/codeGenerator.js";
const PORT = Number(process.env.PORT) || 3000;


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

const MAX_ATTEMPTS = Number(process.env.MAX_ATTEMPTS) || 5;
async function processCode(url:string){
    for(let i = 0; i<MAX_ATTEMPTS; i++){
        try{
            //generate short code
            const shortcode = await codeGenerate(); 
            const result = await pool.query(`INSERT INTO links (short_code, original_url) VALUES ($1, $2) RETURNING id`, [shortcode, url]);
            console.log("Successfull. Database id:", result.rows[0]);
            return shortcode;
        }
        catch(err: any){
            if(err.code !== 23505){
                throw err;
            }
        }
    }
    throw new Error("Max Attempts Reached!!");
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
    try{
        const code = await processCode(url);
        res.status(200).json({shortcode: code, short_url: `http://localhost:${PORT}/${code}`});
    }
    catch(err){
        next(err);
    }

})

app.get("/:code", async (req, res, next ) => {
    const parsed = codeSchema.safeParse(req.params);
    if(!parsed.success){
        res.status(404).json({message: "malformed link"})
        return;
    }
    const parsedCode = parsed.data?.code;
    try{
        const result = await pool.query(`SELECT * FROM links WHERE short_code = $1`, [parsedCode]);
        if(result.rowCount == 0){
            res.status(404).json({message: "No Corresponding URL exists"})
            return
        }
        res.redirect(302, result.rows[0].original_url);
    }
    catch(err){
        return next(err);
    }
})

app.use(endpointHandler)
app.use(errorHandler)

app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});

