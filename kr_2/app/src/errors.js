'use strict';

/** Ошибка с HTTP-статусом и машиночитаемым кодом — отдаётся клиенту как есть. */
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new AppError(400, 'VALIDATION_ERROR', message, details);
const unauthorized = (message = 'Требуется авторизация') => new AppError(401, 'UNAUTHORIZED', message);
const forbidden = (message = 'Недостаточно прав') => new AppError(403, 'FORBIDDEN', message);
const notFound = (message = 'Не найдено') => new AppError(404, 'NOT_FOUND', message);
const conflict = (code, message) => new AppError(409, code, message);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict };
