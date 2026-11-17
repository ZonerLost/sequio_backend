import Joi from "joi";

import { SUPPORTED_LANGUAGES } from "../config/constants";

/**
 * The one place a language arrives from a client.
 *
 * It used to be `Joi.string()` at registration, at Google sign-in and on profile update — so
 * `language: "es"`, `language: "klingon"` and `language: "en-US-posix"` all landed on the user
 * document unchallenged, while `User.language` is typed `"en" | "fr"` and the schema default is
 * `"en"`. Nothing broke visibly because nothing read the field. Notifications read it now, and an
 * unrecognised value there silently costs that user their French.
 *
 * **A region subtag is accepted and folded**, because `fr-CA` is exactly what a phone sends and
 * refusing it would be a 400 on a correct value. The stored form is always the base code.
 */
export const languageSchema = Joi.string()
  .trim()
  .lowercase()
  .custom((value: string, helpers) => {
    const base = value.replace("_", "-").split("-")[0];
    return (SUPPORTED_LANGUAGES as readonly string[]).includes(base)
      ? base
      : helpers.error("any.only");
  })
  .messages({
    "any.only": `Language must be one of: ${SUPPORTED_LANGUAGES.join(", ")}`,
  })
  .optional();

/**
 * Registration's version: fills in English when the field is absent, and **coerces** anything we
 * do not ship instead of refusing it.
 *
 * The coercion is not laziness, it is the difference between a preference and a choice. The app
 * sends `Get.deviceLocale?.languageCode` at sign-up and at Google sign-in — nobody picked it, it is
 * whatever the phone is set to. Rejecting it meant **a phone set to Spanish, German, Arabic or
 * Portuguese could not create an account at all**, which is what shipped in `22c579b` and was live
 * for forty minutes. A preference derived from a device falls back; it never blocks the door.
 *
 * `languageSchema` still refuses an unknown value, because a profile update is a deliberate pick
 * from a list of two and a third value there is a client bug worth surfacing.
 *
 * **Never use this one on an update.** `updateProfile` copies every key Joi leaves on the body into
 * the document, and a `default` puts the key there whether the client sent it or not — so a French
 * user saving their phone number would be quietly switched to English. That is the same shape of
 * bug as DO-NOT #13: a default is for a value nobody has ever supplied, not for one that is merely
 * absent from this request.
 */
export const languageSchemaWithDefault = Joi.string()
  .trim()
  .lowercase()
  .custom((value: string) => {
    const base = value.replace("_", "-").split("-")[0];
    return (SUPPORTED_LANGUAGES as readonly string[]).includes(base) ? base : "en";
  })
  .default("en");
