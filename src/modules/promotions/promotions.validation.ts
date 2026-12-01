import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { booleanField, idParamField, validateIsoDateOrDateTime } from '../../utils/validation.util';

const MAX_MONEY = 9999999999.99;
const PROMO_CODE_PATTERN = /^[A-Za-z0-9_-]{2,50}$/;

const promoCodeField = Joi.string().trim().uppercase().pattern(PROMO_CODE_PATTERN).messages({
  'string.empty': 'Promo code is required',
  'string.pattern.base': 'Promo code must be 2-50 characters and contain only letters, numbers, hyphens, or underscores',
  'any.required': 'Promo code is required',
});

// Allows clearing nullable date fields using either null or empty string ""
// while keeping omitted (undefined) fields untouched on partial updates.
const nullableIsoDateField = (fieldName: string) =>
  Joi.custom((value: unknown, helpers) => {
    if (value === null) {
      return null;
    }
    if (typeof value !== 'string') {
      return helpers.error('any.invalid');
    }
    const trimmed = value.trim();
    if (trimmed === '') {
      return null;
    }
    return validateIsoDateOrDateTime(trimmed, helpers);
  }, 'nullable ISO date/datetime validation')
    .optional()
    .messages({
      'any.invalid': `${fieldName} must be a valid date (YYYY-MM-DD) or ISO 8601 datetime`,
    });

const nullablePositiveNumber = (label: string, max: number, integer = false) =>
  Joi.custom((value: unknown, helpers) => {
    if (value === null) {
      return null;
    }
    if (typeof value === 'string' && value.trim() === '') {
      return null;
    }
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) {
      return helpers.error('any.invalid');
    }
    if (integer && !Number.isInteger(parsed)) {
      return helpers.error('any.invalid');
    }
    return integer ? parsed : Math.round(parsed * 100) / 100;
  }, `nullable positive ${label} validation`)
    .optional()
    .messages({
      'any.invalid': integer
        ? `${label} must be a positive integer`
        : `${label} must be a positive number not exceeding ${max}`,
    });

export const listPromotionsSchema: ValidationSchema = {
  query: Joi.object({
    page: Joi.number().empty('').integer().min(1).default(1),
    limit: Joi.number().empty('').integer().min(1).max(100).default(20),
    discountType: Joi.string().trim().empty('').lowercase().valid('percent', 'fixed').optional(),
    isActive: booleanField().empty('').optional(),
    search: Joi.string().trim().empty('').max(100).optional(),
    sortBy: Joi.string()
      .trim()
      .empty('')
      .valid('id', 'code', 'name', 'discountValue', 'usedCount', 'expiresAt', 'createdAt')
      .default('createdAt'),
    sortOrder: Joi.string().trim().empty('').lowercase().valid('asc', 'desc').default('desc'),
  }),
};

export const promotionIdParamSchema: ValidationSchema = {
  params: Joi.object({
    id: idParamField('Promotion ID'),
  }),
};

export const validatePromoCodeSchema: ValidationSchema = {
  body: Joi.object({
    code: promoCodeField.required(),
    subtotal: Joi.number().min(0).max(MAX_MONEY).precision(2).required().messages({
      'number.base': 'Subtotal must be a valid number',
      'number.min': 'Subtotal cannot be negative',
      'number.max': `Subtotal must not exceed ${MAX_MONEY}`,
      'any.required': 'Subtotal is required',
    }),
  }),
};

export const createPromotionSchema: ValidationSchema = {
  body: Joi.object({
    code: promoCodeField.required(),
    name: Joi.string().trim().min(1).max(150).required().messages({
      'string.empty': 'Promotion name is required',
      'string.max': 'Promotion name must not exceed 150 characters',
      'any.required': 'Promotion name is required',
    }),
    discountType: Joi.string().trim().lowercase().valid('percent', 'fixed').required().messages({
      'any.only': 'Discount type must be percent or fixed',
      'any.required': 'Discount type is required',
    }),
    discountValue: Joi.number()
      .greater(0)
      .precision(2)
      .when('discountType', {
        is: 'percent',
        then: Joi.number().max(100),
        otherwise: Joi.number().max(MAX_MONEY),
      })
      .required()
      .messages({
        'number.base': 'Discount value must be a valid number',
        'number.greater': 'Discount value must be greater than 0',
        'number.max': 'Discount value exceeds the allowed maximum',
        'any.required': 'Discount value is required',
      }),
    minSubtotal: Joi.number().min(0).max(MAX_MONEY).precision(2).empty(Joi.valid('', null)).default(0),
    maxDiscount: nullablePositiveNumber('Maximum discount', MAX_MONEY, false),
    usageLimit: nullablePositiveNumber('Usage limit', 2147483647, true),
    startsAt: nullableIsoDateField('startsAt'),
    expiresAt: nullableIsoDateField('expiresAt'),
    isActive: booleanField().default(true),
  }),
};

export const updatePromotionSchema: ValidationSchema = {
  params: promotionIdParamSchema.params,
  body: Joi.object({
    code: promoCodeField.optional(),
    name: Joi.string().trim().min(1).max(150).optional().messages({
      'string.empty': 'Promotion name cannot be empty',
      'string.max': 'Promotion name must not exceed 150 characters',
    }),
    discountType: Joi.string().trim().lowercase().valid('percent', 'fixed').optional().messages({
      'any.only': 'Discount type must be percent or fixed',
    }),
    discountValue: Joi.number().greater(0).max(MAX_MONEY).precision(2).optional().messages({
      'number.base': 'Discount value must be a valid number',
      'number.greater': 'Discount value must be greater than 0',
    }),
    minSubtotal: Joi.number().min(0).max(MAX_MONEY).precision(2).optional(),
    maxDiscount: nullablePositiveNumber('Maximum discount', MAX_MONEY, false),
    usageLimit: nullablePositiveNumber('Usage limit', 2147483647, true),
    startsAt: nullableIsoDateField('startsAt'),
    expiresAt: nullableIsoDateField('expiresAt'),
    isActive: booleanField().optional(),
  })
    .min(1)
    .messages({
      'object.min': 'At least one promotion field must be provided',
    }),
};

export const updatePromotionStatusSchema: ValidationSchema = {
  params: promotionIdParamSchema.params,
  body: Joi.object({
    isActive: booleanField().required().messages({
      'boolean.base': 'isActive must be a boolean',
      'any.required': 'isActive is required',
    }),
  }),
};

export const promotionsValidation = {
  listPromotionsSchema,
  promotionIdParamSchema,
  validatePromoCodeSchema,
  createPromotionSchema,
  updatePromotionSchema,
  updatePromotionStatusSchema,
};

export default promotionsValidation;
