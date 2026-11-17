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
 * The registration form's version, which fills in English when the field is absent.
 *
 * **Never use this one on an update.** `updateProfile` copies every key Joi leaves on the body into
 * the document, and a `default` puts the key there whether the client sent it or not — so a French
 * user saving their phone number would have been quietly switched to English. That is the same
 * shape of bug as DO-NOT #13: a default is for a value nobody has ever supplied, not for one that
 * is merely absent from this request.
 */
export const languageSchemaWithDefault = languageSchema.default("en");
