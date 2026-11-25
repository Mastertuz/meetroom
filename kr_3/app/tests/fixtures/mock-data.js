'use strict';

/** Детерминированные mock-данные для интеграционных и модульных тестов. */
const MOCK_ADMIN = {
  adminEmail: 'mock.admin@meetroom.test',
  adminPassword: 'MockAdmin123!',
};

const MOCK_USERS = [
  { email: 'alice@mock.test', name: 'Алиса Иванова' },
  { email: 'bob@mock.test', name: 'Боб Петров' },
  { email: 'carol@mock.test', name: 'Кэрол Сидорова' },
];

module.exports = { MOCK_ADMIN, MOCK_USERS };
