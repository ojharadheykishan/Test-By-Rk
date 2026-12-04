const { HttpError } = require("./errors");

function validate(schema, property = "body") {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[property]);
    if (!parsed.success) {
      const message = parsed.error.issues.map(issue => `${issue.path.join(".") || property}: ${issue.message}`).join("; ");
      return next(new HttpError(400, "VALIDATION_ERROR", message));
    }
    req[property] = parsed.data;
    return next();
  };
}

module.exports = { validate };
