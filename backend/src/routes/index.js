const express = require('express');
const healthRoutes = require('./health.routes');
const authRoutes = require('./auth.routes');
const matchesRoutes = require('./matches.routes');

const router = express.Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/matches', matchesRoutes);

module.exports = router;
