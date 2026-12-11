class DatabaseUnavailableError extends Error {
  constructor(message = 'MySQL database is unavailable.') {
    super(message);
    this.name = 'DatabaseUnavailableError';
    this.statusCode = 503;
  }
}

module.exports = DatabaseUnavailableError;
