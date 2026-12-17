import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

/**
 * `Cache.get` for a caller that must not inherit another caller's interrupt. `Cache` keeps an
 * interrupted lookup's entry until the lookup has stopped, so a caller arriving then fails with a
 * bare interrupt; the entry is gone by that time, and one more `get` starts a fresh lookup.
 */
export const getCached = <Key, A, E, R>(
  cache: Cache.Cache<Key, A, E, R>,
  key: Key,
): Effect.Effect<A, E, R> =>
  Cache.get(cache, key).pipe(
    Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Cache.get(cache, key)),
  );
