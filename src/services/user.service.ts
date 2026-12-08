import { UserRepository } from "../repository/user.repository";
import { UserReportRepository } from "../repository/user-report.repository";
import { IUser } from "../types";
import { OtpRepository } from "../repository/otp.repository";
import { uploadToS3, deleteFromS3 } from "../helpers/s3.helper";
import { sendEmail, otpEmailTemplate } from "../helpers/email.helper";
import { generateOTP, getOTPExpiry } from "../helpers/otp.helper";
import { AppError } from "../middleware/error.middleware";
import { AddressParts } from "../helpers/geocoding.helper";
import { resolveCoordinates, coordinateUpdate } from "../helpers/location.helper";
import { HTTP_STATUS } from "../config/constants";
import { ENV } from "../config/env";
import { REPORT_REASONS, ReportReason } from "../models/user-report.model";
import { presenceOf } from "../helpers/presence.helper";
import { ageStatusOf } from "../helpers/compliance.helper";
import { residencyStatusOf } from "../helpers/residency.helper";
import { identityStatusFrom } from "./identity.service";

const userRepo = new UserRepository();
const otpRepo = new OtpRepository();
const reportRepo = new UserReportRepository();

export class UserService {
  async getProfile(userId: string) {
    const user = await userRepo.findById(userId);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    return this.withCompliance(this.sanitizeEmail(user), user);
  }

  /**
   * Adds a `compliance` block so a client knows whether to prompt for a date of birth.
   *
   * Served on the profile rather than at a separate endpoint because the app already fetches this
   * on launch, and a dedicated call would be one more thing for three clients to remember. The
   * fields are deliberately explicit rather than a single boolean: `needsDateOfBirth` means "ask",
   * `blocked` means "refuse", and today the first is true for every account while the second is
   * false for all of them.
   */
  private withCompliance(plain: Record<string, unknown>, user: IUser) {
    return {
      ...plain,
      compliance: {
        age: ageStatusOf(user),
        residency: residencyStatusOf(user),
        identity: identityStatusFrom(user),
      },
    };
  }

  private sanitizeEmail(user: IUser) {
    const obj: Record<string, unknown> = (user as any).toObject();
    if (typeof obj.email === "string" && obj.email.endsWith("@placeholder.local")) obj.email = null;
    return obj;
  }

  async updateProfile(userId: string, data: Record<string, unknown>) {
    const update: Record<string, unknown> = {};

    // Handle email — only phone-auth users with a placeholder email can set a real one
    if (data.email) {
      const currentUser = await userRepo.findById(userId);
      if (!currentUser) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

      const newEmail = (data.email as string).toLowerCase();

      // Block only if email is already verified — unverified or placeholder can be updated
      if (currentUser.isEmailVerified) {
        throw new AppError(
          "Email cannot be changed via profile update",
          HTTP_STATUS.BAD_REQUEST
        );
      }

      const conflict = await userRepo.findByEmail(newEmail);
      if (conflict && conflict._id.toString() !== userId) {
        throw new AppError("Email already in use", HTTP_STATUS.CONFLICT);
      }

      update.email = newEmail;
      update.isEmailVerified = false;

      // Send verification OTP for the new email
      const otp = generateOTP();
      await otpRepo.create({
        userId: currentUser._id,
        email: newEmail,
        otp,
        type: "email_verification",
        expiresAt: getOTPExpiry(ENV.OTP_EXPIRES_IN_MINUTES),
      });

      if (ENV.NODE_ENV === "development") {
        // Local only. This code changes the address on an account, so logging it in production is
        // worse than the sign-in OTP: it is an account-takeover path that survives a password reset.
        console.log(`\n=============================`);
        console.log(`📧 [dev] Email link OTP for ${newEmail}: ${otp}`);
        console.log(`=============================\n`);
      }

      if (ENV.NODE_ENV !== "development") {
        try {
          await sendEmail(
            newEmail,
            "Verify Your Email - Zip Rental",
            otpEmailTemplate(otp, currentUser.firstName)
          );
        } catch (err) {
          console.error(`Verification email failed for ${newEmail}:`, err);
        }
      }
    }

    // Set by the loop below when the caller sent a location; geocoded after it, so the merge can
    // read the stored values the caller omitted.
    let locationChanged: (AddressParts & { coordinates?: unknown }) | null = null;

    for (const [key, value] of Object.entries(data)) {
      if (key === "email") continue; // already handled above
      /**
       * Flattened to dot paths, like `location`, and for the same reason: assigning the object
       * would replace the whole subdocument (DO-NOT #3) and take `verifiedAt`, `verifiedBy` and
       * `verificationNote` with it.
       *
       * **Changing the declaration clears any verification**, which is the part worth being
       * deliberate about. An administrator verified a specific number; carrying that `verifiedAt`
       * over to a different number the owner typed afterwards would turn a real check into a rubber
       * stamp, and nothing in the record would show it had happened.
       */
      if (key === "taxRegistration" && value && typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          update[`taxRegistration.${k}`] = v;
        }
        update["taxRegistration.declaredAt"] = new Date();
        update["taxRegistration.verifiedAt"] = null;
        update["taxRegistration.verifiedBy"] = null;
        update["taxRegistration.verificationNote"] = null;
        continue;
      }
      if (key === "location" && value && typeof value === "object") {
        // Marked for geocoding after this loop, so the merge can read what is already stored.
        locationChanged = value as AddressParts & { coordinates?: unknown };
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k === "coordinates" && v && typeof v === "object") {
            for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
              update[`location.coordinates.${ck}`] = cv;
            }
          } else {
            update[`location.${k}`] = v;
          }
        }
      } else {
        update[key] = value;
      }
    }

    /**
     * Give the profile coordinates too.
     *
     * The app needs these for its GPS-denied fallback: when a renter refuses location permission,
     * it centres "near me" on their profile address instead. Exactly 1 of 37 users had a point, so
     * that fallback would have been centred on nothing.
     *
     * Merged with what is stored, because a profile update often sends one field.
     */
    if (locationChanged) {
      const current = await userRepo.findById(userId);
      const resolved = await resolveCoordinates({
        address: locationChanged.address ?? current?.location?.address ?? null,
        city: locationChanged.city ?? current?.location?.city ?? null,
        province: locationChanged.province ?? current?.location?.province ?? null,
        country: locationChanged.country ?? current?.location?.country ?? null,
        coordinates: locationChanged.coordinates,
      });
      if (resolved) Object.assign(update, coordinateUpdate(resolved.point, resolved));
    }

    const user = await userRepo.updateById(userId, update);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    // The same block the profile read carries, so a client that has just supplied a date of birth
    // sees the prompt disappear without a second request.
    return this.withCompliance(this.sanitizeEmail(user), user);
  }

  async updateProfilePhoto(userId: string, fileBuffer: Buffer, mimeType: string) {
    const user = await userRepo.findById(userId);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    if (user.profilePhoto) {
      await deleteFromS3(user.profilePhoto).catch(() => {});
    }
    const photoUrl = await uploadToS3(fileBuffer, mimeType, "profile-photos");
    return userRepo.updateById(userId, { profilePhoto: photoUrl });
  }

  async uploadIdentityDocument(userId: string, fileBuffer: Buffer, mimeType: string) {
    const docUrl = await uploadToS3(fileBuffer, mimeType, "identity-docs");
    const user = await userRepo.updateById(userId, { identityDocument: docUrl });
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    return { message: "Identity document uploaded. Verification in progress." };
  }

  /** Online state and last-seen time, safe to show to any signed-in user. */
  async getPresence(targetId: string) {
    const user = await userRepo.findById(targetId);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    return { userId: targetId, ...presenceOf(targetId, user) };
  }

  async blockUser(userId: string, targetId: string) {
    if (userId === targetId) {
      throw new AppError("Cannot block yourself", HTTP_STATUS.BAD_REQUEST);
    }
    const target = await userRepo.findById(targetId);
    if (!target) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    await userRepo.blockUser(userId, targetId);
  }

  async unblockUser(userId: string, targetId: string) {
    const target = await userRepo.findById(targetId);
    if (!target) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    await userRepo.unblockUser(userId, targetId);
  }

  async getBlockedUsers(userId: string) {
    const user = await userRepo.getBlockedUsers(userId);
    if (!user) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);
    return user.blockedUsers;
  }

  async reportUser(
    reporterId: string,
    targetId: string,
    data: { reason: ReportReason; description?: string; conversationId?: string }
  ) {
    if (reporterId === targetId) {
      throw new AppError("Cannot report yourself", HTTP_STATUS.BAD_REQUEST);
    }
    if (!REPORT_REASONS.includes(data.reason)) {
      throw new AppError(
        `Invalid reason. Must be one of: ${REPORT_REASONS.join(", ")}`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    const target = await userRepo.findById(targetId);
    if (!target) throw new AppError("User not found", HTTP_STATUS.NOT_FOUND);

    const existing = await reportRepo.findExisting(reporterId, targetId);
    if (existing) {
      throw new AppError(
        "You have already submitted a report against this user",
        HTTP_STATUS.CONFLICT
      );
    }

    return reportRepo.create({
      reportedBy: reporterId,
      reportedUser: targetId,
      reason: data.reason,
      description: data.description,
      conversationId: data.conversationId,
    });
  }
}
