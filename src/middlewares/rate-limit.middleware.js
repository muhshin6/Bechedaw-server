const DEFAULT_MESSAGE = "Too many requests. Please wait a moment before trying again.";

const defaultKeyGenerator = (req) =>
  req.ip || req.socket?.remoteAddress || "unknown";

/**
 * Dependency-free in-memory fixed-window rate limiter.
 * Intended for a single API instance; distributed deployments should swap in
 * a shared store (e.g. Redis) via the limiter option on createAssistantRouter.
 */
export const createRateLimiter = ({
  windowMs = 60_000,
  max = 20,
  now = Date.now,
  keyGenerator = defaultKeyGenerator,
  message = DEFAULT_MESSAGE,
} = {}) => {
  const buckets = new Map();

  const prune = (timestamp) => {
    if (buckets.size < 1000) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= timestamp) buckets.delete(key);
    }
  };

  return (req, res, next) => {
    const timestamp = now();
    const key = keyGenerator(req);
    prune(timestamp);

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= timestamp) {
      bucket = { count: 0, resetAt: timestamp + windowMs };
      buckets.set(key, bucket);
    }

    if (bucket.count >= max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000));
      res.set("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({ error: message, retryAfterSeconds });
    }

    bucket.count += 1;
    res.set("X-RateLimit-Limit", String(max));
    res.set("X-RateLimit-Remaining", String(max - bucket.count));
    res.set("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    next();
  };
};
