import { Request, Response, NextFunction } from "express";
import { ItemService } from "../services/item.service";
import { sendSuccess, sendCreated } from "../helpers/response.helper";
import { viewerFor } from "../helpers/location-privacy.helper";
import { requestLanguage } from "../i18n";

const itemService = new ItemService();

export class ItemController {
  async createItem(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.createItem(req.user!.userId, req.body);
      sendCreated(res, "Item created successfully", item);
    } catch (err) { next(err); }
  }

  async getItems(req: Request, res: Response, next: NextFunction) {
    try {
      // Section 5.4: who is asking decides whether the exact address comes back. These
      // routes carry `identify`, so `req.user` is set when a token was sent and absent
      // otherwise — an anonymous caller is simply never entitled.
      const { items, pagination } = await itemService.getItems(
        req.query,
        await viewerFor(req.user),
        requestLanguage(req)
      );
      sendSuccess(res, "Items retrieved", items, 200, pagination);
    } catch (err) { next(err); }
  }

  async getItemById(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.getItemById(
        String(req.params.id),
        await viewerFor(req.user),
        requestLanguage(req)
      );
      sendSuccess(res, "Item retrieved", item);
    } catch (err) { next(err); }
  }

  async getMyListings(req: Request, res: Response, next: NextFunction) {
    try {
      const items = await itemService.getMyListings(req.user!.userId, requestLanguage(req));
      sendSuccess(res, "My listings retrieved", items);
    } catch (err) { next(err); }
  }

  async updateItem(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.updateItem(
        String(req.params.id),
        req.user!.userId,
        req.body
      );
      sendSuccess(res, "Item updated", item);
    } catch (err) { next(err); }
  }

  async deleteItem(req: Request, res: Response, next: NextFunction) {
    try {
      await itemService.deleteItem(String(req.params.id), req.user!.userId);
      sendSuccess(res, "Item deleted");
    } catch (err) { next(err); }
  }

  async uploadPhotos(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.files || !Array.isArray(req.files) || req.files.length === 0) {
        res.status(400).json({ success: false, message: "No files uploaded" });
        return;
      }
      const item = await itemService.uploadItemPhotos(
        String(req.params.id),
        req.user!.userId,
        req.files
      );
      sendSuccess(res, "Photos uploaded", item);
    } catch (err) { next(err); }
  }

  async deletePhoto(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.deleteItemPhoto(
        String(req.params.id),
        req.user!.userId,
        req.body.photoUrl
      );
      sendSuccess(res, "Photo deleted", item);
    } catch (err) { next(err); }
  }

  async updateAvailability(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.updateAvailability(
        String(req.params.id),
        req.user!.userId,
        req.body
      );
      sendSuccess(res, "Availability updated", item);
    } catch (err) { next(err); }
  }

  async pauseListing(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.pauseListing(String(req.params.id), req.user!.userId);
      sendSuccess(res, "Listing paused", item);
    } catch (err) { next(err); }
  }

  async resumeListing(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.resumeListing(String(req.params.id), req.user!.userId);
      sendSuccess(res, "Listing resumed", item);
    } catch (err) { next(err); }
  }

  async getFeed(req: Request, res: Response, next: NextFunction) {
    try {
      const { lat, lng, radius, distance, limit } = req.query;
      const result = await itemService.getFeed({
        lat: lat ? Number(lat) : undefined,
        lng: lng ? Number(lng) : undefined,
        // `distance` is the alias the app already sends; the service holds the default.
        radius: radius ? Number(radius) : distance ? Number(distance) : undefined,
        limit: limit ? Number(limit) : 10,
      }, await viewerFor(req.user), requestLanguage(req));
      sendSuccess(res, "Feed retrieved", result);
    } catch (err) { next(err); }
  }

  async classifyTitle(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await itemService.classifyTitle(String(req.query.title ?? ""));
      sendSuccess(res, "Classification suggested", result);
    } catch (err) { next(err); }
  }

  async getCatalog(_req: Request, res: Response, next: NextFunction) {
    try {
      const catalog = await itemService.getCatalog();
      sendSuccess(res, "Catalog retrieved", catalog);
    } catch (err) { next(err); }
  }

  async getFormConfig(_req: Request, res: Response, next: NextFunction) {
    try {
      const config = itemService.getFormConfig();
      sendSuccess(res, "Form config retrieved", config);
    } catch (err) { next(err); }
  }

  async getBoostConfig(_req: Request, res: Response, next: NextFunction) {
    try {
      const config = itemService.getBoostConfig();
      sendSuccess(res, "Boost config retrieved", config);
    } catch (err) { next(err); }
  }

  async boostListing(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.boostListing(String(req.params.id), req.user!.userId);
      sendSuccess(res, "Listing boosted successfully", item);
    } catch (err) { next(err); }
  }

  async updatePickupSchedule(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.updatePickupSchedule(
        String(req.params.id),
        req.user!.userId,
        req.body
      );
      sendSuccess(res, "Pickup schedule updated", item);
    } catch (err) { next(err); }
  }

  async updateDeliverySchedule(req: Request, res: Response, next: NextFunction) {
    try {
      const item = await itemService.updateDeliverySchedule(
        String(req.params.id),
        req.user!.userId,
        req.body
      );
      sendSuccess(res, "Delivery schedule updated", item);
    } catch (err) { next(err); }
  }
}