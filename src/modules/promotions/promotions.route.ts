import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/authenticate';
import { promoValidateRateLimiter } from '../../middlewares/rate-limiter';
import { validate } from '../../middlewares/validate';
import promotionsController from './promotions.controller';
import {
  createPromotionSchema,
  listPromotionsSchema,
  promotionIdParamSchema,
  updatePromotionSchema,
  updatePromotionStatusSchema,
  validatePromoCodeSchema,
} from './promotions.validation';

const router = Router();

router.use('/promotions', authenticate);

router.get('/promotions', authorize('owner', 'manager'), validate(listPromotionsSchema), promotionsController.listPromotions);
router.post('/promotions/validate', promoValidateRateLimiter, authorize('owner', 'manager', 'cashier'), validate(validatePromoCodeSchema), promotionsController.validatePromoCode);
router.get('/promotions/:id', authorize('owner', 'manager'), validate(promotionIdParamSchema), promotionsController.getPromotionById);
router.post('/promotions', authorize('owner'), validate(createPromotionSchema), promotionsController.createPromotion);
router.put('/promotions/:id', authorize('owner'), validate(updatePromotionSchema), promotionsController.updatePromotion);
router.patch('/promotions/:id/status', authorize('owner'), validate(updatePromotionStatusSchema), promotionsController.updatePromotionStatus);
router.delete('/promotions/:id', authorize('owner'), validate(promotionIdParamSchema), promotionsController.deletePromotion);

export default router;
