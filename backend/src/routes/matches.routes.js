const express = require('express');
const { z } = require('zod');
const matchesController = require('../controllers/matches.controller');
const simulateController = require('../controllers/simulate.controller');
const predictionsController = require('../controllers/predictions.controller');
const chatController = require('../controllers/chat.controller');
const askController = require('../controllers/ask.controller');
const { authenticate, requireRole } = require('../middleware/auth');
const validate = require('../middleware/validate');

const router = express.Router();

const simulateBodySchema = z
  .object({
    action: z.enum(['step', 'start', 'stop', 'reset']).optional().default('step'),
    intervalMs: z.number().int().min(500).max(30000).optional(),
    event: z
      .object({
        eventType: z.enum(['run', 'wicket', 'wide', 'no_ball', 'bye', 'leg_bye']),
        runsOffBat: z.number().int().min(0).max(6).optional(),
        extraRuns: z.number().int().min(0).max(5).optional(),
        isWicket: z.boolean().optional(),
        wicketType: z.string().trim().min(2).max(40).optional(),
      })
      .optional(),
  })
  .optional()
  .default({ action: 'step' });

const predictionBodySchema = z
  .object({
    inningsNo: z.coerce.number().int().min(1).max(2),
    overNo: z.coerce.number().int().min(1).max(50),
    bucket: z.enum(['0-5', '6-10', '11+']).optional(),
    bucketLabel: z.enum(['0-5', '6-10', '11+']).optional(),
  })
  .refine((data) => Boolean(data.bucket || data.bucketLabel), {
    message: "Prediction bucket is required ('0-5', '6-10', or '11+').",
    path: ['bucket'],
  });

const chatBodySchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(500, 'Message cannot exceed 500 characters.'),
});

const askBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Question must be at least 3 characters.')
    .max(500, 'Question cannot exceed 500 characters.'),
  parentQuestionId: z.string().uuid('parentQuestionId must be a valid UUID.').nullable().optional(),
});

router.get('/', matchesController.listMatches);
router.get('/:id', matchesController.getMatch);
router.get('/:id/balls', simulateController.getBalls);

router.post(
  '/:id/predictions',
  authenticate,
  validate(predictionBodySchema),
  predictionsController.createPrediction
);
router.get('/:id/predictions', authenticate, predictionsController.listMyPredictions);
router.get('/:id/leaderboard', predictionsController.getLeaderboard);

router.get('/:id/chat', chatController.listMessages);
router.post(
  '/:id/chat',
  authenticate,
  validate(chatBodySchema),
  chatController.sendMessage
);

router.get('/:id/ask/history', authenticate, askController.getAskHistory);
router.post(
  '/:id/ask',
  authenticate,
  validate(askBodySchema),
  askController.askMatch
);

router.post(
  '/:id/simulate',
  authenticate,
  requireRole('admin'),
  validate(simulateBodySchema),
  simulateController.simulate
);

module.exports = router;
