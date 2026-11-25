'use strict';

const roomEtag = (room) => `W/"room-${room.id}-v${room.version}"`;

module.exports = { roomEtag };
