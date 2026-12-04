class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function notFound(req, res, next) {
  next(new HttpError(404, "NOT_FOUND", "The requested resource was not found."));
}

function errorHandler(error, req, res, _next) {
  if (error?.code === "P2002") {
    return res.status(409).json({ error: { code: "CONFLICT", message: "A record with these details already exists." } });
  }
  if (error?.code === "P2025") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "The requested record was not found." } });
  }
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const code = error?.code || "INTERNAL_ERROR";
  if (status >= 500) console.error("API error", { requestId: req.id, message: error?.message, stack: error?.stack });
  return res.status(status).json({
    error: {
      code,
      message: status >= 500 ? "An unexpected server error occurred." : error.message
    }
  });
}

module.exports = { HttpError, notFound, errorHandler };
