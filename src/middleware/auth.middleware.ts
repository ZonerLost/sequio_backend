import { Request, Response, NextFunction } from "express";
import { verifyAccessToken } from "../helpers/jwt.helper";
import { sendError } from "../helpers/response.helper";
import { HTTP_STATUS } from "../config/constants";

export const authenticate = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      sendError(res, "Access token required", HTTP_STATUS.UNAUTHORIZED);
      return;
    }
    const token = authHeader.split(" ")[1];
    const payload = verifyAccessToken(token);
    req.user = payload;
    next();
  } catch {
    sendError(res, "Invalid or expired access token", HTTP_STATUS.UNAUTHORIZED);
  }
};

/**
 * Reads the token when there is one, and never refuses.
 *
 * For routes that are public but answer *differently* to a signed-in caller. Browsing listings is
 * the case that forced it: section 5.4 hides a listing's exact address until the viewer has a
 * confirmed booking, and `GET /items` has no `authenticate`, so until now an owner looking at
 * their own listing was indistinguishable from a stranger and would have had it hidden from them.
 *
 * **A bad token is ignored rather than rejected.** The route works without one, so refusing an
 * expired token here would turn a browse into a 401 for somebody who never needed to be signed in
 * — and the app's token refresh is not guaranteed to have run before a background fetch. The
 * caller is simply treated as anonymous, which is the safe direction for a privacy rule.
 */
export const identify = (req: Request, _res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    try {
      req.user = verifyAccessToken(authHeader.split(" ")[1]);
    } catch {
      // Anonymous. Deliberately silent: see above.
    }
  }
  next();
};

export const authorize = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      sendError(
        res,
        "You do not have permission to perform this action",
        HTTP_STATUS.FORBIDDEN
      );
      return;
    }
    next();
  };
};