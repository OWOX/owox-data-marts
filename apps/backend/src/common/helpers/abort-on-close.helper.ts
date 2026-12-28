import type { Response } from 'express';

/** A signal that aborts when the client drops the request before its response is sent. */
export function abortOnClose(response: Response): AbortSignal {
  const abortController = new AbortController();
  // Listens on the response: a request's own 'close' fires as soon as its body has been read.
  response.on('close', () => {
    if (!response.writableFinished) abortController.abort();
  });
  return abortController.signal;
}
