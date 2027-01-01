import { catchError, defer, EMPTY, Observable, retry, tap, timer } from "rxjs";

/** The pauses before the rights are asked for again, after an answer which says nothing about them. */
export const REREAD_PAUSES = [2000, 5000, 15000];

/**
 * Asks what may be done by now, and again after a pause when that fails. `unknown` is called for each failure: until an
 * answer comes, nothing which was revealed should stay visible. After the last try the next sync asks again.
 */
export function rereadWithPauses<T>(read: () => Promise<T>, unknown: () => void): Observable<T> {
  return defer(read).pipe(
    tap({ error: unknown }),
    retry({ count: REREAD_PAUSES.length, delay: (_, tried) => timer(REREAD_PAUSES[tried - 1]) }),
    catchError(() => EMPTY),
  );
}
