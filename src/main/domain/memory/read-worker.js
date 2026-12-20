'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { memoryStatus, listMemory } = require('../../memory');

const { operation, options } = workerData;
const read = operation === 'status' ? memoryStatus : listMemory;
parentPort.postMessage(read(options));
