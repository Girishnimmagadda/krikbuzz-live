const predictionService = require('../services/prediction.service');

async function createPrediction(req, res, next) {
  try {
    const matchId = req.params.id;
    const { inningsNo, overNo, bucket, bucketLabel } = req.body;
    const selectedBucket = bucket || bucketLabel;

    const prediction = await predictionService.submitPrediction({
      userId: req.user.id,
      matchId,
      inningsNo,
      overNo,
      bucketLabel: selectedBucket,
    });

    res.status(201).json({ prediction });
  } catch (err) {
    next(err);
  }
}

async function listMyPredictions(req, res, next) {
  try {
    const predictions = await predictionService.getUserPredictions(req.params.id, req.user.id);
    res.status(200).json({
      matchId: req.params.id,
      buckets: predictionService.BUCKETS.map((b) => b.label),
      predictions,
    });
  } catch (err) {
    next(err);
  }
}

async function getLeaderboard(req, res, next) {
  try {
    const leaderboard = await predictionService.getLeaderboard(req.params.id);
    res.status(200).json({
      matchId: req.params.id,
      leaderboard,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { createPrediction, listMyPredictions, getLeaderboard };
