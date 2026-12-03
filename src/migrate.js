import { createPool, migrate } from './db.js';

const pool = createPool(process.env.DATABASE_URL);
await migrate(pool);
console.log('Base de datos lista.');
await pool.end();
