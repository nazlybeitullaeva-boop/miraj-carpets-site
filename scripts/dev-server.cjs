// Isolated local integration harness: synthetic credentials and an in-memory database only. Never used in production.
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = 'postgres://local-test'; process.env.OWNER_API_TOKEN = process.env.OWNER_API_TOKEN || 'local-e2e-only'; process.env.SITE_URL = 'http://localhost:4180';
const { newDb } = require('pg-mem'); const { Pool } = newDb().adapters.createPg(); global.__mirazhTestPool = new Pool();
require('./serve.cjs').createServer({ port: 4180 }).then(() => console.log('Local isolated integration harness :4180'));
