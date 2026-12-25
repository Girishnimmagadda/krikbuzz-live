const matchStatsService = require('../services/matchStats.service');
const HttpError = require('../utils/httpError');

async function askMatch(req, res, next) {
  try {
    const result = await matchStatsService.askMatch(req.params.id, req.body.question, {
      userId: req.user.id,
      parentQuestionId: req.body.parentQuestionId || null,
    });
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getAskHistory(req, res, next) {
  try {
    const wantsAll = req.query.scope === 'all' || req.query.all === 'true';
    if (wantsAll) {
      if (req.user.role !== 'admin') {
        throw new HttpError(403, 'Forbidden: only admins can view all fan questions.');
      }
      const history = await matchStatsService.getAllConversationHistory(
        req.params.id,
        req.query.limit
      );
      return res.status(200).json({
        matchId: req.params.id,
        scope: 'all',
        count: history.length,
        history,
      });
    }

    const history = await matchStatsService.getConversationHistory(
      req.params.id,
      req.user.id,
      req.query.limit
    );
    res.status(200).json({
      matchId: req.params.id,
      scope: 'self',
      count: history.length,
      history,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { askMatch, getAskHistory };
