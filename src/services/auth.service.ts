import { UserRepository } from "../repository/user.repository";
import { OtpRepository } from "../repository/otp.repository";
import { RefreshTokenModel } from "../models/refreshToken.model";
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
} from "../helpers/jwt.helper";
import { generateOTP, getOTPExpiry } from "../helpers/otp.helper";
import {
  sendEmail,
  otpEmailTemplate,
  resetPasswordEmailTemplate,
} from "../helpers/email.helper";
import { AppError } from "../middleware/error.middleware";
import { HTTP_STATUS, CONSTANTS } from "../config/constants";
import { UNDERAGE_REFUSAL_MESSAGE, isAdult } from "../helpers/compliance.helper";
import { logger } from "../config/logger";
import { ENV } from "../config/env";
import bcrypt from "bcryptjs";
import { OAuth2Client } from "google-auth-library";
import { verifyAppleIdentityToken } from "../helpers/apple-auth.helper";
import { sendOtpSMS } from "../helpers/sms.helper";
import { IUser } from "../types";

const userRepo = new UserRepository();
const otpRepo = new OtpRepository();
const googleClient = new OAuth2Client(ENV.GOOGLE_CLIENT_ID);

/**
 * Every Google OAuth client ID whose tokens we accept, newest config first.
 *
 * Deduplicated and trimmed, because these are pasted by hand into a dashboard and a stray space or a
 * repeated value is the normal failure. Empty means "accept nothing" rather than "accept anything".
 */
const googleAudiences = (): string[] => {
  const raw = `${ENV.GOOGLE_CLIENT_IDS || ""},${ENV.GOOGLE_CLIENT_ID || ""}`;
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
};

export class AuthService {
  async register(data: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    language: string;
    dateOfBirth?: Date;
  }) {
    const emailExists = await userRepo.emailExists(data.email);
    if (emailExists)
      throw new AppError("Email already registered", HTTP_STATUS.CONFLICT);

    /**
     * The 18+ check, again.
     *
     * `registerSchema` already refuses an under-18 date of birth, so this is defence in depth — but
     * it is the right kind: the architecture puts business rules in the service, and a future caller
     * that reaches `register()` without going through that validator would otherwise create an
     * account the Terms forbid. It costs one comparison.
     */
    if (data.dateOfBirth && !isAdult(data.dateOfBirth)) {
      throw new AppError(UNDERAGE_REFUSAL_MESSAGE, HTTP_STATUS.FORBIDDEN);
    }

    const user = await userRepo.create({
      email: data.email,
      password: data.password,
      firstName: data.firstName,
      lastName: data.lastName,
      language: (data.language as "en" | "fr") ?? "en",
      authProvider: "email",
      ...(data.dateOfBirth ? { dateOfBirth: new Date(data.dateOfBirth) } : {}),
    });
    await this.sendVerificationOTP(user);

    return {
      message: "Registration successful. Please verify your email.",
      userId: user._id,
    };
  }

  async sendVerificationOTP(user: IUser) {
    const otp = generateOTP();
    await otpRepo.create({
      userId: user._id,
      email: user.email,
      otp,
      type: "email_verification",
      expiresAt: getOTPExpiry(ENV.OTP_EXPIRES_IN_MINUTES),
    });

    if (ENV.NODE_ENV === "development") {
      // Local only. An OTP is a credential: printing it unconditionally put a live code for every
      // account into CloudWatch, where anyone who can read the logs could verify any email.
      console.log(`\n=============================`);
      console.log(`📧 [dev] OTP for ${user.email}: ${otp}`);
      console.log(`=============================\n`);
      return;
    }

    try {
      await sendEmail(
        user.email,
        "Verify Your Email - Larissa",
        otpEmailTemplate(otp, user.firstName)
      );
    } catch (emailError) {
      console.error(`Email sending failed for ${user.email}:`, emailError);
    }
  }

  async verifyEmail(email: string, otp: string) {
    const user = await userRepo.findByEmail(email);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    if (user.isEmailVerified)
      throw new AppError("Email already verified", HTTP_STATUS.BAD_REQUEST);

    const otpRecord = await otpRepo.findValid(
      user._id.toString(),
      otp,
      "email_verification"
    );
    if (!otpRecord)
      throw new AppError("Invalid or expired OTP", HTTP_STATUS.BAD_REQUEST);

    await otpRepo.markUsed(otpRecord._id.toString());
    await userRepo.updateById(user._id.toString(), { isEmailVerified: true });

    // Re-fetch user to get updated data
    const updatedUser = await userRepo.findById(user._id.toString());
    if (!updatedUser) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    const tokens = await this.generateAndSaveTokens(updatedUser);
    return {
      message: "Email verified successfully",
      ...tokens,
      user: this.sanitizeUser(updatedUser),
    };
  }

  async login(email: string, password: string) {
    const user = await userRepo.findByEmail(email, true);
    if (!user)
      throw new AppError("Invalid email or password", HTTP_STATUS.UNAUTHORIZED);
    if (!user.isEmailVerified)
      throw new AppError(
        "Please verify your email first",
        HTTP_STATUS.UNAUTHORIZED
      );
    if (user.isBanned)
      throw new AppError(
        "Your account has been suspended",
        HTTP_STATUS.FORBIDDEN
      );
    if (user.authProvider !== "email")
      throw new AppError(
        `Please login with ${user.authProvider}`,
        HTTP_STATUS.BAD_REQUEST
      );

    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid)
      throw new AppError("Invalid email or password", HTTP_STATUS.UNAUTHORIZED);

    await userRepo.updateById(user._id.toString(), { lastLoginAt: new Date() });
    const tokens = await this.generateAndSaveTokens(user);
    return { ...tokens, user: this.sanitizeUser(user) };
  }

  /**
   * **Sign in with Google.**
   *
   * ## A bad token is a 401, not a 500
   *
   * `verifyIdToken` **throws** on anything it dislikes — a malformed token, a wrong audience, an
   * expired one — and those errors are not `AppError`s, so `errorHandler` mapped every one of them
   * to `500 Internal server error`. Reported by the app team on 2026-12-26: *"a bad token should be
   * a 400/401, so the app can tell 'refused' from 'server broken'."* They are right, and it is worse
   * than cosmetic: a 500 tells a client to retry and tells an on-call engineer to go looking for an
   * outage, when the correct response is "this token is not acceptable, stop".
   *
   * **The reason is logged, never returned.** Which audience we expected is a configuration detail,
   * and an attacker probing for accepted client IDs should learn nothing from the response — the
   * same rule `apple-auth.helper.ts` follows, where every failure answers one 401.
   *
   * ## Several audiences, because one app has several client IDs
   *
   * `verifyIdToken` accepts an array, and a mobile app genuinely needs one: Google issues the ID
   * token against the **Web/server** client ID on Android and a different one on iOS, so a single
   * value refuses one platform or the other. `GOOGLE_CLIENT_IDS` takes a comma-separated list and
   * falls back to the old singular `GOOGLE_CLIENT_ID`, so nothing breaks before the new value is
   * pushed.
   *
   * **It has no default, deliberately** — like `APPLE_BUNDLE_ID`. A guessed audience accepts tokens
   * Google signed for somebody else's app, which are cryptographically perfect and belong to another
   * product's users. Unset refuses everything, loudly.
   */
  async googleLogin(idToken: string, language: string = "en") {
    const audience = googleAudiences();
    if (audience.length === 0) {
      logger.error("[auth/google] no GOOGLE_CLIENT_IDS configured — refusing every token");
      throw new AppError("Google sign-in is not configured", HTTP_STATUS.UNAUTHORIZED);
    }

    let ticket;
    try {
      ticket = await googleClient.verifyIdToken({ idToken, audience });
    } catch (err) {
      // The commonest cause by far is an audience mismatch, which looks identical to a forged token
      // from the outside — so the expected list goes to the log, where whoever is debugging the
      // client can actually find it.
      logger.warn("[auth/google] token rejected", {
        reason: err instanceof Error ? err.message : String(err),
        acceptedAudiences: audience,
      });
      throw new AppError("Invalid Google token", HTTP_STATUS.UNAUTHORIZED);
    }

    const payload = ticket.getPayload();
    if (!payload || !payload.email)
      throw new AppError("Invalid Google token", HTTP_STATUS.UNAUTHORIZED);

    let user = await userRepo.findByGoogleId(payload.sub);
    if (!user) user = await userRepo.findByEmail(payload.email);

    if (!user) {
      user = await userRepo.create({
        email: payload.email,
        firstName: payload.given_name || "User",
        lastName: payload.family_name || "",
        profilePhoto: payload.picture,
        googleId: payload.sub,
        authProvider: "google",
        isEmailVerified: true,
        language: language as "en" | "fr",
      });
    } else if (!user.googleId) {
      await userRepo.updateById(user._id.toString(), {
        googleId: payload.sub,
        isEmailVerified: true,
      });
    }

    if (user.isBanned)
      throw new AppError(
        "Your account has been suspended",
        HTTP_STATUS.FORBIDDEN
      );

    await userRepo.updateById(user._id.toString(), { lastLoginAt: new Date() });
    const tokens = await this.generateAndSaveTokens(user);
    return { ...tokens, user: this.sanitizeUser(user) };
  }

  /**
   * **Sign in with Apple.** Mandatory for the App Store once an app offers any other third-party
   * sign-in, and this one offers Google — so the button is not optional, it is a review condition.
   *
   * Deliberately the same shape as `googleLogin`: same lookup order, same ban check, same tokens,
   * same `sanitizeUser`. A second sign-in path that returned a slightly different payload is how a
   * client ends up with two code paths for one screen.
   *
   * ## Two things Apple does that Google does not
   *
   * **The name arrives once, and only once.** Apple sends `firstName`/`lastName` on the *first*
   * authorization for an app and never again — not in the identity token at all, but alongside it,
   * which is why they are separate optional arguments rather than read from the token. A returning
   * user's request carries no name, so an existing account must not be overwritten with "User".
   *
   * **The email may be a private relay.** `…@privaterelay.appleid.com` is a real, deliverable
   * address that forwards, so it is stored and used like any other — but it means **matching on
   * email cannot recognise a returning user**, because somebody who hid their address once and not
   * another time looks like two people. `appleId` is the stable key and the lookup leads with it.
   */
  async appleLogin(
    identityToken: string,
    language: string = "en",
    firstName?: string,
    lastName?: string
  ) {
    let identity;
    try {
      identity = await verifyAppleIdentityToken(identityToken);
    } catch (err) {
      /**
       * One message for every failure. "Wrong audience" and "bad signature" are both just "this
       * token is not usable" to an app, and the detail belongs in the log rather than in a response
       * an attacker can read back.
       */
      logger.warn("Apple identity token rejected", { reason: String(err) });
      throw new AppError("Invalid Apple token", HTTP_STATUS.UNAUTHORIZED);
    }

    let user = await userRepo.findByAppleId(identity.appleId);
    // Only fall back to email when Apple gave a real one — a relay address is not an identity.
    if (!user && identity.email) user = await userRepo.findByEmail(identity.email);

    if (!user) {
      if (!identity.email) {
        /**
         * Apple omits the email when the user has previously signed in and revoked nothing, which
         * should not happen for an account we have never seen. Refusing beats inventing a
         * placeholder address that later collides with a real one.
         */
        throw new AppError(
          "Apple did not provide an email address for this account. Sign in again from the Apple " +
            "ID settings, or use another method.",
          HTTP_STATUS.BAD_REQUEST
        );
      }
      user = await userRepo.create({
        email: identity.email,
        firstName: firstName || "User",
        lastName: lastName || "",
        appleId: identity.appleId,
        authProvider: "apple",
        // Apple has already verified it, including a relay address, which it controls.
        isEmailVerified: true,
        language: language as "en" | "fr",
      });
    } else if (!user.appleId) {
      // An existing account signing in with Apple for the first time — link, never overwrite.
      await userRepo.updateById(user._id.toString(), {
        appleId: identity.appleId,
        isEmailVerified: true,
      });
    }

    if (user.isBanned) {
      throw new AppError("Your account has been suspended", HTTP_STATUS.FORBIDDEN);
    }

    await userRepo.updateById(user._id.toString(), { lastLoginAt: new Date() });
    const tokens = await this.generateAndSaveTokens(user);
    return { ...tokens, user: this.sanitizeUser(user) };
  }

  async forgotPassword(email: string) {
    const user = await userRepo.findByEmail(email);
    if (!user)
      return { message: "If this email exists, a reset code has been sent" };

    // otpRepo.create retires any code already outstanding, so only the newest one works.
    const otp = generateOTP();
    await otpRepo.create({
      userId: user._id,
      email: user.email,
      otp,
      type: "password_reset",
      expiresAt: getOTPExpiry(ENV.OTP_EXPIRES_IN_MINUTES),
    });

    if (ENV.NODE_ENV === "development") {
      // Local only, and never through the logger: a password-reset code is a credential. This used
      // to print unconditionally, which put a live code for every account into CloudWatch — anyone
      // who could read the logs could take over any account.
      console.log(`🔑 [dev] password reset code for ${email}: ${otp}`);
    } else {
      try {
        await sendEmail(
          email,
          "Password Reset Code - Atussa",
          resetPasswordEmailTemplate(otp, user.firstName)
        );
      } catch (emailError) {
        // The response stays deliberately vague either way, so this log is the only signal that
        // sending is broken. Through the logger, so it is searchable, and without the code in it.
        logger.error("Password reset email failed", {
          email,
          message: (emailError as Error).message,
        });
      }
    }

    return { message: "If this email exists, a reset code has been sent" };
  }

  async resetPassword(email: string, otp: string, newPassword: string) {
    const user = await userRepo.findByEmail(email);

    /**
     * One message for both "no such account" and "wrong code".
     *
     * This used to answer "User not found" with a 404 for an unknown email, which told an attacker
     * exactly which addresses have accounts — and made the careful wording in forgotPassword
     * pointless, since the same question could be asked here and answered honestly.
     */
    const refuse = () =>
      new AppError("That code is invalid or has expired", HTTP_STATUS.BAD_REQUEST);

    if (!user) throw refuse();

    const otpRecord = await otpRepo.findValid(
      user._id.toString(),
      otp,
      "password_reset"
    );
    if (!otpRecord) throw refuse();

    await otpRepo.markUsed(otpRecord._id.toString());
    const hashed = await bcrypt.hash(newPassword, CONSTANTS.BCRYPT_ROUNDS);
    await userRepo.updateById(user._id.toString(), { password: hashed });
    await RefreshTokenModel.updateMany(
      { userId: user._id },
      { isRevoked: true }
    );
    return { message: "Password reset successfully. Please login again." };
  }

  async sendPhoneOtp(phone: string) {
    // Normalize: always store/lookup with + prefix for consistency
    const normalizedPhone = phone.startsWith("+") ? phone : `+${phone}`;

    let user = await userRepo.findByPhone(normalizedPhone);

    if (user) {
      // Existing user — check before doing anything else
      if (user.isBanned) throw new AppError("Your account has been suspended", HTTP_STATUS.FORBIDDEN);
    } else {
      // New user — create placeholder, name filled on verify
      user = await userRepo.create({
        phone: normalizedPhone,
        firstName: "User",
        email: `phone_${normalizedPhone.replace(/\D/g, "")}@placeholder.local`,
        authProvider: "email",
        isEmailVerified: false,
        isPhoneVerified: false,
      });
    }

    const otp = generateOTP();
    await otpRepo.create({
      userId: user._id,
      phone: normalizedPhone,
      otp,
      type: "phone_verification",
      expiresAt: getOTPExpiry(ENV.OTP_EXPIRES_IN_MINUTES),
    });

    if (ENV.NODE_ENV === "development") {
      // Local only — see the note on the email OTP above. A phone code logged in production is a
      // live account-takeover path for anyone with log access.
      console.log(`\n=============================`);
      console.log(`📱 [dev] Phone OTP for ${normalizedPhone}: ${otp}`);
      console.log(`=============================\n`);
    }

    if (ENV.NODE_ENV !== "development") {
      try {
        await sendOtpSMS(normalizedPhone, otp);
      } catch (smsError) {
        console.error(`SMS sending failed for ${normalizedPhone}:`, smsError);
        // Don't throw — OTP is saved, user can retry or use console OTP in dev
      }
    }

    return { message: "OTP sent to your phone number" };
  }

  async verifyPhoneOtp(phone: string, otp: string, firstName?: string, lastName?: string) {
    const normalizedPhone = phone.startsWith("+") ? phone : `+${phone}`;
    const user = await userRepo.findByPhone(normalizedPhone);
    if (!user) throw new AppError("Phone number not found", HTTP_STATUS.NOT_FOUND);
    if (user.isBanned) throw new AppError("Your account has been suspended", HTTP_STATUS.FORBIDDEN);

    const otpRecord = await otpRepo.findValid(user._id.toString(), otp, "phone_verification");
    if (!otpRecord) throw new AppError("Invalid or expired OTP", HTTP_STATUS.BAD_REQUEST);

    await otpRepo.markUsed(otpRecord._id.toString());

    const updates: Record<string, unknown> = { isPhoneVerified: true, lastLoginAt: new Date() };
    if (firstName) updates.firstName = firstName;
    if (lastName) updates.lastName = lastName;

    await userRepo.updateById(user._id.toString(), updates);
    const updatedUser = await userRepo.findById(user._id.toString());
    if (!updatedUser) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    const tokens = await this.generateAndSaveTokens(updatedUser);
    return {
      ...tokens,
      user: this.sanitizeUser(updatedUser),
      isNewUser: !user.isPhoneVerified,
    };
  }

  async resendPhoneOtp(phone: string) {
    const normalizedPhone = phone.startsWith("+") ? phone : `+${phone}`;
    const user = await userRepo.findByPhone(normalizedPhone);
    if (!user) throw new AppError("Phone number not found. Please call send-otp first.", HTTP_STATUS.NOT_FOUND);
    if (user.isBanned) throw new AppError("Your account has been suspended", HTTP_STATUS.FORBIDDEN);

    return this.sendPhoneOtp(normalizedPhone);
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await userRepo.findById(userId, true);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    const isValid = await user.comparePassword(currentPassword);
    if (!isValid) throw new AppError("Current password is incorrect", HTTP_STATUS.BAD_REQUEST);

    const hashed = await bcrypt.hash(newPassword, CONSTANTS.BCRYPT_ROUNDS);
    await userRepo.updateById(userId, { password: hashed });
    return { message: "Password changed successfully" };
  }

  async refreshTokens(refreshToken: string) {
    const payload = verifyRefreshToken(refreshToken);
    const tokenRecord = await RefreshTokenModel.findOne({
      token: refreshToken,
      isRevoked: false,
    });
    if (!tokenRecord)
      throw new AppError("Invalid refresh token", HTTP_STATUS.UNAUTHORIZED);

    const user = await userRepo.findById(payload.userId);
    if (!user || !user.isActive)
      throw new AppError("User not found", HTTP_STATUS.UNAUTHORIZED);

    await RefreshTokenModel.findByIdAndUpdate(tokenRecord._id, {
      isRevoked: true,
    });
    return this.generateAndSaveTokens(user);
  }

  async logout(refreshToken: string) {
    await RefreshTokenModel.findOneAndUpdate(
      { token: refreshToken },
      { isRevoked: true }
    );
    return { message: "Logged out successfully" };
  }

  async resendVerification(email: string) {
    const user = await userRepo.findByEmail(email);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    if (user.isEmailVerified)
      throw new AppError("Email already verified", HTTP_STATUS.BAD_REQUEST);
    await this.sendVerificationOTP(user);
    return { message: "Verification OTP resent successfully" };
  }

  private async generateAndSaveTokens(user: IUser) {
    const payload = {
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
    };
    const accessToken = generateAccessToken(payload);
    const refreshToken = generateRefreshToken(payload);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    await RefreshTokenModel.create({
      userId: user._id,
      token: refreshToken,
      expiresAt,
    });
    return { accessToken, refreshToken };
  }

  private sanitizeUser(user: IUser) {
    return {
      _id: user._id,
      email: user.email?.endsWith("@placeholder.local") ? null : user.email,
      phone: user.phone,
      firstName: user.firstName,
      lastName: user.lastName,
      profilePhoto: user.profilePhoto,
      isEmailVerified: user.isEmailVerified,
      isPhoneVerified: user.isPhoneVerified,
      isIdentityVerified: user.isIdentityVerified,
      language: user.language,
      role: user.role,
    };
  }
}