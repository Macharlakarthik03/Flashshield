const { ValidationError, ConflictError } = require('../services/rateLimitService');

function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method} ${req.originalUrl} does not exist.`,
  });
}

function errorHandler(err, req, res, next) {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: 'Invalid JSON',
      message: 'Request body contains malformed JSON.',
    });
  }

  if (err instanceof ValidationError || err.name === 'TypeError' || err.name === 'RangeError') {
    return res.status(400).json({
      error: 'Bad Request',
      message: err.message,
    });
  }

  if (err instanceof ConflictError || err.statusCode === 409) {
    return res.status(409).json({
      error: 'Conflict',
      message: err.message,
    });
  }

  if (err.statusCode === 503) {
    return res.status(503).json({
      error: 'Service Unavailable',
      message: err.message,
    });
  }

  return res.status(500).json({
    error: 'Internal Server Error',
    message: err.message || 'An unexpected server error occurred.',
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
