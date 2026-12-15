import fs from 'fs';
import path from 'path';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { env, validateProductionEnvironment } from './config/env';
import { csrfOriginGuard } from './middleware/auth';
import { apiRateLimiter } from './middleware/rateLimit';
import { errorHandler } from './middleware/errorHandler';

import authRoutes from './routes/auth';
import dashboardRoutes from './routes/dashboard';
import customersRoutes from './routes/customers';
import ordersRoutes from './routes/orders';
import karigarsRoutes from './routes/karigars';
import attendanceRoutes from './routes/attendance';
import tasksRoutes from './routes/tasks';
import materialsRoutes from './routes/materials';
import equipmentRoutes from './routes/equipment';
import expensesRoutes from './routes/expenses';
import paymentsRoutes from './routes/payments';
import calendarRoutes from './routes/calendar';
import notificationsRoutes from './routes/notifications';
import reportsRoutes from './routes/reports';
import settingsRoutes from './routes/settings';
import systemRoutes from './routes/system';

export function createApp() {
  validateProductionEnvironment();
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (env.nodeEnv === 'production') {
          if (env.corsOrigin.includes(origin)) return cb(null, true);
          return cb(Object.assign(new Error('Origin not allowed by CORS'), { statusCode: 403 }));
        }
        if (env.corsOrigin.length === 0) return cb(null, true);
        if (env.corsOrigin.includes(origin) || origin.endsWith('.e2b.app')) {
          return cb(null, true);
        }
        return cb(Object.assign(new Error('Origin not allowed by CORS'), { statusCode: 403 }));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Type'],
      exposedHeaders: ['Content-Disposition'],
    })
  );

  app.use(cookieParser(env.cookieSecret));
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  app.use('/api', csrfOriginGuard);
  app.use('/api', apiRateLimiter);

  app.use('/api/auth', authRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/customers', customersRoutes);
  app.use('/api/orders', ordersRoutes);
  app.use('/api/karigars', karigarsRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/tasks', tasksRoutes);
  app.use('/api/materials', materialsRoutes);
  app.use('/api/equipment', equipmentRoutes);
  app.use('/api/expenses', expensesRoutes);
  app.use('/api/payments', paymentsRoutes);
  app.use('/api/calendar', calendarRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/system', systemRoutes);

  // Serve built frontend SPA when available
  const frontendDist = path.resolve(env.backendRoot, '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
  });

  app.use(errorHandler);
  return app;
}
