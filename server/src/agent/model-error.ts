// Classify failures without logging raw messages, URLs, headers, keys or bodies.
export function modelFailureDetails(error: unknown) {
  type Failure = { name?: unknown; message?: unknown; status?: unknown; statusCode?: unknown;
    code?: unknown; cause?: unknown; errors?: unknown };
  const value = error as Failure | null;
  const knownNames = ['TypeError', 'Error', 'ApiError', 'AbortError', 'TimeoutError'];
  const errorType = typeof value?.name === 'string' && knownNames.includes(value.name) ? value.name : 'UnknownError';
  const knownCodes = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'CERT_HAS_EXPIRED',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'EACCES', 'EPERM',
    'ENETUNREACH', 'EHOSTUNREACH', 'EPROTO', 'ERR_TLS_CERT_ALTNAME_INVALID',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'UND_ERR_INVALID_ARG', 'UND_ERR_SOCKET',
    'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE'];
  const queue: unknown[] = [error]; const seen = new Set<unknown>();
  let causeCode: string | undefined; let httpStatus: number | undefined;
  let invalidHeader = false; let timeout = false; let network = false;
  for (let count = 0; queue.length && count < 8; count++) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const node = current as Failure;
    const message = typeof node.message === 'string' ? node.message : '';
    invalidHeader ||= /ByteString|invalid.*header|header.*invalid|invalid character/i.test(message);
    timeout ||= /timeout|timed out|TIMEOUT|abort/i.test(message);
    network ||= /fetch failed|network|ENOTFOUND/i.test(message);
    if (!causeCode && typeof node.code === 'string' && knownCodes.includes(node.code)) causeCode = node.code;
    const status = node.status ?? node.statusCode;
    if (!httpStatus && typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) httpStatus = status;
    if (node.cause) queue.push(node.cause);
    if (Array.isArray(node.errors)) queue.push(...node.errors.slice(0, 4));
  }
  const category = invalidHeader ? 'INVALID_HEADER'
    : timeout ? 'REQUEST_TIMEOUT'
    : causeCode || network ? 'NETWORK_ERROR'
    : httpStatus ? 'HTTP_ERROR' : 'UNKNOWN';
  return { errorType, category, ...(causeCode ? { causeCode } : {}), ...(httpStatus ? { httpStatus } : {}) };
}
