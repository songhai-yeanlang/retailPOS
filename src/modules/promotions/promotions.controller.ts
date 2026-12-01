import type { NextFunction, Request, Response } from 'express';
import ApiError from '../../utils/api-error';
import { getRequestMeta } from '../../utils/request.util';
import promotionsService from './promotions.service';
import type {
  CreatePromotionInput,
  ListPromotionsQuery,
  UpdatePromotionInput,
  UpdatePromotionStatusInput,
  ValidatePromoCodeInput,
} from './promotions.service';

export const listPromotions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const query = req.query as unknown as ListPromotionsQuery;
    const { items, pagination } = await promotionsService.listPromotions(query);

    res.status(200).json({
      success: true,
      message: 'Promo codes retrieved successfully',
      data: items,
      pagination,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const getPromotionById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const id = Number(req.params.id);
    const data = await promotionsService.getPromotionById(id);

    res.status(200).json({
      success: true,
      message: 'Promo code retrieved successfully',
      data,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const validatePromoCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const payload = req.body as ValidatePromoCodeInput;
    const data = await promotionsService.validatePromoCode(payload);

    res.status(200).json({
      success: true,
      message: 'Promo code is valid',
      data,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const createPromotion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication is required');
    }

    const payload = req.body as CreatePromotionInput;
    const data = await promotionsService.createPromotion(req.user, payload, getRequestMeta(req));

    res.status(201).json({
      success: true,
      message: 'Promo code created successfully',
      data,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const updatePromotion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication is required');
    }

    const id = Number(req.params.id);
    const payload = req.body as UpdatePromotionInput;
    const data = await promotionsService.updatePromotion(req.user, id, payload, getRequestMeta(req));

    res.status(200).json({
      success: true,
      message: 'Promo code updated successfully',
      data,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const updatePromotionStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication is required');
    }

    const id = Number(req.params.id);
    const payload = req.body as UpdatePromotionStatusInput;
    const data = await promotionsService.updatePromotionStatus(req.user, id, payload, getRequestMeta(req));

    res.status(200).json({
      success: true,
      message: `Promo code ${data.isActive ? 'activated' : 'deactivated'} successfully`,
      data,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const deletePromotion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!req.user) {
      throw ApiError.unauthorized('Authentication is required');
    }

    const id = Number(req.params.id);
    await promotionsService.deletePromotion(req.user, id, getRequestMeta(req));

    res.status(200).json({
      success: true,
      message: 'Promo code deleted successfully',
      data: null,
    });
  } catch (error: unknown) {
    next(error);
  }
};

export const promotionsController = {
  listPromotions,
  getPromotionById,
  validatePromoCode,
  createPromotion,
  updatePromotion,
  updatePromotionStatus,
  deletePromotion,
};

export default promotionsController;
