// Only finite client observations cross the heartbeat boundary.
export async function observeDispatch(url, token, controller, fetchImpl = fetch) {
  const timeout = AbortSignal.timeout(110_000);
  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.any([controller.signal, timeout]) });
    if (response.status !== 200) return { outcome: 'error', errorCode: 'HTTP_ERROR' };
    let result;
    try { result = await response.json(); }
    catch { return { outcome: 'error', errorCode: timeout.aborted ? 'TIMEOUT' : 'INVALID_RESPONSE' }; }
    if (result?.ok !== true || typeof result?.data?.processed !== 'boolean') return { outcome: 'error', errorCode: 'INVALID_RESPONSE' };
    return { outcome: result.data.processed ? 'processed' : 'idle', errorCode: null };
  } catch {
    return { outcome: 'error', errorCode: timeout.aborted ? 'TIMEOUT' : 'TRANSPORT_ERROR' };
  }
}
