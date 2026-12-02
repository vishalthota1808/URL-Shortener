import dotenv from "dotenv";

export async function setup() {
    dotenv.config({ path: ".env.test", override: true }); // route everything to the test database from here on

    const { runMigrations } = await import("../src/db/migrate.js");
    const { pool } = await import("../src/db/pool.js");

    try {
        await runMigrations();
        console.log("TEST DB:", process.env.DB_NAME);
    } finally {
        await pool.end();
    }
}
