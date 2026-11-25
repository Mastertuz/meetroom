'use strict';

const { createActivityService } = require('./activityService');
const { createAuthService } = require('./authService');
const { createBookingService } = require('./bookingService');
const { createRoomService } = require('./roomService');
const { createFeedbackService } = require('./feedbackService');
const { createUserAdminService } = require('./userAdminService');

/** Сборка сервисов: зависимости передаются явно (Dependency Injection без контейнера). */
function createServices(deps) {
  return {
    activity: createActivityService(deps),
    auth: createAuthService(deps),
    bookings: createBookingService(deps),
    rooms: createRoomService(deps),
    feedback: createFeedbackService(deps),
    userAdmin: createUserAdminService(deps),
  };
}

module.exports = { createServices };
