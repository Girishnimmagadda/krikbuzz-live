const simulatorService = require('../services/simulator.service');
const matchService = require('../services/match.service');
const HttpError = require('../utils/httpError');

async function getBalls(req, res, next) {
  try {
    const matchId = req.params.id;
    const rawSince = req.query.since;
    let sinceSeq = 0;
    if (rawSince !== undefined && rawSince !== '') {
      const parsed = Number(rawSince);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new HttpError(400, 'Query parameter "since" must be a non-negative integer.');
      }
      sinceSeq = parsed;
    }

    const balls = await simulatorService.getBallsSince(matchId, sinceSeq);
    const match = await matchService.getMatchById(matchId);

    res.status(200).json({
      matchId,
      since: sinceSeq,
      latestSeq: match.latestSeq,
      count: balls.length,
      balls,
    });
  } catch (err) {
    next(err);
  }
}

async function simulate(req, res, next) {
  try {
    const matchId = req.params.id;
    const { action = 'step', event = null, intervalMs } = req.body || {};

    if (action === 'start') {
      await matchService.getMatchById(matchId);
      const status = await simulatorService.startSimulator(matchId, intervalMs);
      return res.status(200).json({ action: 'start', ...status });
    }

    if (action === 'stop') {
      await matchService.getMatchById(matchId);
      const status = await simulatorService.stopSimulator(matchId);
      return res.status(200).json({ action: 'stop', ...status });
    }

    if (action === 'reset') {
      const match = await simulatorService.resetMatch(matchId);
      return res.status(200).json({ action: 'reset', match });
    }

    if (action === 'step') {
      const result = await simulatorService.simulateOneBall(matchId, event);
      return res.status(201).json({
        action: 'step',
        seq: result.ball.seq,
        ball: result.ball,
        match: result.match,
        overCompleted: result.overCompleted,
        inningsCompleted: result.inningsCompleted,
      });
    }

    throw new HttpError(400, `Unsupported simulate action: '${action}'.`);
  } catch (err) {
    next(err);
  }
}

module.exports = { getBalls, simulate };
