'use strict';

function closeHttpServer(server, timeoutMs) {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let completed = false;
    const finish = error => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
    }, timeoutMs);
    timer.unref?.();
    try {
      server.close(finish);
      server.closeIdleConnections?.();
    } catch (error) {
      finish(error);
    }
  });
}

function createRuntimeShutdown({ getServer, closeLedger, timeoutMs = 5000 }) {
  let pending;
  return function shutdown() {
    if (!pending) {
      pending = (async () => {
        try {
          await closeHttpServer(getServer(), timeoutMs);
        } finally {
          await closeLedger();
        }
      })();
    }
    return pending;
  };
}

module.exports = { createRuntimeShutdown };
