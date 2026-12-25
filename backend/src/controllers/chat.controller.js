const chatService = require('../services/chat.service');

async function listMessages(req, res, next) {
  try {
    const messages = await chatService.listApprovedMessages(req.params.id, req.query.limit);
    res.status(200).json({
      matchId: req.params.id,
      count: messages.length,
      messages,
    });
  } catch (err) {
    next(err);
  }
}

async function sendMessage(req, res, next) {
  try {
    const saved = await chatService.postChatMessage({
      matchId: req.params.id,
      user: req.user,
      message: req.body.message,
    });
    res.status(201).json({ message: saved });
  } catch (err) {
    next(err);
  }
}

module.exports = { listMessages, sendMessage };
