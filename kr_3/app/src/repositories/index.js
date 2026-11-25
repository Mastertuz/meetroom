'use strict';

const { transaction } = require('../db');

/** Фабрика репозиториев: единственная точка, где бизнес-логика связывается с конкретной СУБД. */
function createRepositories({ db, prep }) {
  const deps = { prep };
  return {
    users: require('./users')(deps),
    sessions: require('./sessions')(deps),
    rooms: require('./rooms')(deps),
    equipment: require('./equipment')(deps),
    bookings: require('./bookings')(deps),
    notifications: require('./notifications')(deps),
    activity: require('./activity')(deps),
    feedback: require('./feedback')(deps),
    admin: require('./admin')(deps),
    /** Unit of Work: всё, что выполнено внутри fn, фиксируется или откатывается целиком. */
    transaction: (fn) => transaction(db, fn),
  };
}

module.exports = { createRepositories };
