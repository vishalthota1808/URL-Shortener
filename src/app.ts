import express, { type NextFunction } from "express";
import { boolean, partialRecord, regex, validate, ZodError } from "zod";
import { URLSchema } from "./schemas/url.schema.js";
import {codeSchema} from "./schemas/code.schema.js"
import { pool } from "./db/pool.js";
import { codeGenerate } from "./utilities/codeGenerator.js";
import { aliasSchema } from "./schemas/alias.schema.js";
import { parse } from "dotenv";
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
    const parsedBody = URLSchema.safeParse(req.body);
    const parsedQueryParams = aliasSchema.safeParse(req.query);
    if(!parsedBody.success){
        return next(parsedBody.error);
    }
    const url = parsedBody.data.url;

    if(url.length > 2048){
        return next("Url size limit exceded!")
    }

    if(!parsedQueryParams.success){
        return next(parsedQueryParams.error);
    }
    const alias = parsedQueryParams.data.alias;

    try{
        const response = await pool.query(`SELECT * FROM links WHERE short_code = $1`, [alias]);
        if(response.rowCount !== 0){
            res.status(409).json({message: "alias already taken!"});
            return;
        }
        const result = await pool.query(`INSERT INTO links (short_code, original_url) VALUES ($1, $2)`, [alias, url]);
        res.status(200).json({alias: alias, short_url: `http://localhost:${PORT}/${alias}`})
    }
    catch(err){
        return next(err);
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
    const parsedCode = req.params.code;
    try{
        const result = await pool.query(`SELECT * FROM links WHERE short_code = $1`, [parsedCode]);
        if(result.rowCount === 0){
            res.status(404).json({message: "No Corresponding URL exists"})
            return
        }
        res.redirect(302, result.rows[0].original_url); 
        //here especially 302 redirect[temporary redirect] is used instead of 301[permanent redirect]. 301 redirect can be interfered with many other aspects like click trackign, link expiry, destination edits bcoz, 301 redirect makes the new URL as final url and removes the old url and also stores this new URL in its cache. so repeated url fetched directly serves from the cache instead of reaching from the needed server[like us].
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

