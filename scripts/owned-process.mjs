function isRunning(child) {
  return child?.exitCode === null && child?.signalCode === null;
}

/**
 * Stop a tracked child, including its process group when the caller has
 * explicitly marked a detached child as owned by this rehearsal.
 */
export function terminateOwnedChild(child, signal = 'SIGTERM') {
  if (!isRunning(child)) return false;

  const pid = child.pid;
  if (child.__ownedProcessGroup === true && Number.isSafeInteger(pid) && pid > 1 && process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      // The child can exit between the state check and process-group signal.
      // Do not fall back to a potentially reused PID in that case.
      if (error?.code === 'ESRCH') return false;
      throw error;
    }
  }

  return child.kill(signal);
}

/**
 * Await a tracked child and fail on cancellation, timeout, or a non-zero exit.
 */
export async function awaitOwnedChild(child, signal, timeoutMs = 120_000) {
  let timer;
  let force;
  let timedOut = false;
  let stopRequested = false;
  let terminationError;
  let removeChildListeners = () => {};

  const requestStop = timedOutRequest => {
    if (timedOutRequest) timedOut = true;
    if (stopRequested) return;
    stopRequested = true;
    try {
      terminateOwnedChild(child, 'SIGTERM');
    } catch (error) {
      terminationError = error;
    }
    force = setTimeout(() => {
      try {
        terminateOwnedChild(child, 'SIGKILL');
      } catch (error) {
        terminationError ??= error;
      }
    }, 1_000);
  };

  const completion = new Promise((resolve, reject) => {
    if (!isRunning(child)) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }

    let settled = false;
    const cleanup = () => {
      child.off('error', onError);
      child.off('close', onClose);
    };
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onError = error => settle(reject, error);
    const onClose = (code, closeSignal) => settle(resolve, { code, signal: closeSignal });
    removeChildListeners = cleanup;
    child.once('error', onError);
    child.once('close', onClose);
  });

  const onAbort = () => requestStop(false);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  timer = setTimeout(() => requestStop(true), Math.max(0, timeoutMs));

  try {
    const result = await completion;
    signal?.throwIfAborted();
    if (timedOut) throw new Error(`The owned ${child.__label || 'child'} process timed out.`);
    if (terminationError) throw terminationError;
    if (result.code !== 0) throw new Error(`The owned ${child.__label || 'child'} process failed.`);
  } finally {
    clearTimeout(timer);
    clearTimeout(force);
    signal?.removeEventListener('abort', onAbort);
    removeChildListeners();
  }
}
