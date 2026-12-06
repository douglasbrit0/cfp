// Local server. On Vercel, api/index.js serves the API and public/ is served as static files.
import http from 'node:http';
import { handle } from './app.js';

const PORT = Number(process.env.PORT) || 3000;

http.createServer(handle).listen(PORT, () => {
  console.log(`CFP Predictor running on http://localhost:${PORT}`);
  if (!process.env.DATABASE_URL) console.warn('DATABASE_URL is not set, so the API will return errors.');
  if (!process.env.ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD is not set, so the admin page is disabled.');
});
