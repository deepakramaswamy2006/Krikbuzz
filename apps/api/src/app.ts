import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.routes.js';
import { usersRouter } from './routes/users.routes.js';
import { adminRouter } from './routes/admin.routes.js';
import { matchesRouter } from './routes/matches.routes.js';
import { predictionsRouter } from './routes/predictions.routes.js';
import { roomsRouter } from './routes/rooms.routes.js';
import { aiRouter } from './routes/ai.routes.js';
import { logger } from './logger.js';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin: config.CLIENT_URL,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);
app.use(express.json({ limit: '32kb' }));

app.use('/api', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/admin', adminRouter);
app.use('/api/matches', matchesRouter);
app.use('/api/matches', predictionsRouter);
app.use('/api/matches', aiRouter);
app.use('/api/rooms', roomsRouter);

app.use((_request, response) => {
  response.status(404).json({ error: 'Not found' });
});

const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  logger.error({ error: error instanceof Error ? error.name : 'UnknownError' }, 'Request failed');
  const status = typeof error?.status === 'number' && error.status >= 400 && error.status < 500
    ? error.status : 500;
  response.status(status).json({ error: status === 500 ? 'Internal server error' : 'Invalid request' });
};
app.use(errorHandler);
