import { pool } from "../src/db/pool.js";
const result = await pool.query(`SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'`)
console.log(result.rows)