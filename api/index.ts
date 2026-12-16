import express from 'express';
import { createApiRouter } from '../server/apiRouter.ts';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));
app.use('/api', createApiRouter());

export default app;
