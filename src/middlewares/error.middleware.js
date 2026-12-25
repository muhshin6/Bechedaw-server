export const notFound = (_req, res) => {
  res.status(404).json({ error: "Not found" });
};

export const errorHandler = (err, _req, res, _next) => {
  const status = Number.isInteger(err.statusCode)
    ? err.statusCode
    : Number.isInteger(err.status)
      ? err.status
      : 500;

  if (status >= 500) console.error(err);

  res.status(status).json({
    error: err.body?.message || err.message || "Internal server error",
  });
};
