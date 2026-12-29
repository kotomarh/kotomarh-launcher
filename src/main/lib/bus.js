'use strict';

const { EventEmitter } = require('events');

// Простая шина событий: модули main-процесса шлют события, main.js пересылает их в окно.
const bus = new EventEmitter();
bus.setMaxListeners(50);

module.exports = bus;
