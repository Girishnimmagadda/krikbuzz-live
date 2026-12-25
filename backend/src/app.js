const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const env = require('./config/env');
const routes = require('./routes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const HttpError = require('./utils/httpError');
const simulatorService = require('./services/simulator.service');
const predictionService = require('./services/prediction.service');
const geminiService = require('./services/gemini.service');

// Wire transactional over-end prediction scoring hook once
simulatorService.setOverCompletedTxHook(predictionService.scoreCompletedOver);

// Wire async post-commit AI commentary hook once (never blocks commit or WS ball broadcast)
if (!global.__krikbuzzCommentaryHookRegistered) {
  simulatorService.registerPostCommitHook((ball, match) =>
    geminiService.handlePostCommitCommentary(ball, match, simulatorService.emitEvent)
  );
  global.__krikbuzzCommentaryHookRegistered = true;
}

function createApp() {
  const app = express();
  // Trust Render / reverse proxy headers
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (env.corsOrigins.includes('*') || env.corsOrigins.includes(normalized)) {
          return callback(null, true);
        }
        return callback(new HttpError(403, `CORS origin denied: ${origin}`));
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = createApp;
