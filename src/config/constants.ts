/**
 * The languages this platform actually ships, and the single list everything derives from.
 *
 * `as const` on purpose: `src/i18n` takes its `Language` union straight from here, so adding a
 * third language makes `tsc` name every catalogue entry that lacks it rather than letting it ship
 * half-translated. **Do not add one until it is really translated** — `GET /languages` used to
 * advertise fifteen while the server could produce two, which is a promise the app then displays
 * in a settings screen.
 */
export const SUPPORTED_LANGUAGES = ["en", "fr"] as const;

export const CONSTANTS = {
  BCRYPT_ROUNDS: 12,
  OTP_LENGTH: 6,
  MAX_FILE_SIZE: 5 * 1024 * 1024, // 5MB
  ALLOWED_IMAGE_TYPES: ["image/jpeg", "image/png", "image/webp"],
  MAX_ITEM_PHOTOS: 5,
  DEFAULT_PAGE_SIZE: 10,
  MAX_PAGE_SIZE: 50,
  SUPPORTED_LANGUAGES,
  DEFAULT_LANGUAGE: "en",
};

export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYMENT_REQUIRED: 402,
  UNPROCESSABLE: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER: 500,
  // Upstream failures: BAD_GATEWAY when a third party errors, SERVICE_UNAVAILABLE when a feature is
  // not configured on this server (missing key) or the third party is unreachable.
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
};