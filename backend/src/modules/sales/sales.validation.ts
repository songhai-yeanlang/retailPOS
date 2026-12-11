import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { idParamField, isoDateField } from '../../utils/validation.util';

const MAX_MONEY = 9999999999.99;
const MAX_ITEM_QTY = 1000000;

const nonNegativeMoneyField = (label: string) =>
  Joi.number().min(0).max(MAX_MONEY).precision(2).messages({
    'number.base': `${label} must be a valid number`,
    'number.min': `${label} cannot be negative`,
    'number.max': `${label} must not exceed ${MAX_MONEY}`,
    'any.required': `${label} is required`,
  });

export const listSalesSchema: ValidationSchema = {
  query: Joi.object({
    page: Joi.number().empty('').integer().min(1).default(1),
    limit: Joi.number().empty('').integer().min(1).max(100).default(20),
    userId: Joi.number().empty('').integer().positive().optional(),
    customerId: Joi.number().empty('').integer().positive().optional(),
    paymentMethodId: Joi.number().empty('').integer().positive().optional(),
    status: Joi.string().trim().empty('').lowercase().valid('completed', 'cancelled', 'refunded').optional(),
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    search: Joi.string().trim().empty('').max(100).optional(),
    sortBy: Joi.string().trim().empty('').valid('id', 'createdAt', 'totalAmount', 'status').default('createdAt'),
    sortOrder: Joi.string().trim().empty('').lowercase().valid('asc', 'desc').default('desc'),
  }),
};

export const saleIdParamSchema: ValidationSchema = {
  params: Joi.object({
    id: idParamField('Sale ID'),
  }),
};

export const saleInvoiceParamSchema: ValidationSchema = {
  params: Joi.object({
    invoiceNo: Joi.string().trim().min(1).max(50).required().messages({
      'string.empty': 'Invoice number is required',
      'string.max': 'Invoice number must not exceed 50 characters',
      'any.required': 'Invoice number is required',
    }),
  }),
};

export const createSaleSchema: ValidationSchema = {
  body: Joi.object({
    customerId: Joi.number().integer().positive().allow('', null).optional().messages({
      'number.base': 'Customer ID must be a valid number',
      'number.integer': 'Customer ID must be an integer',
      'number.positive': 'Customer ID must be a positive integer',
    }),
    paymentMethodId: Joi.number().integer().positive().required().messages({
      'number.base': 'Payment method ID must be a valid number',
      'number.integer': 'Payment method ID must be an integer',
      'number.positive': 'Payment method ID must be a positive integer',
      'any.required': 'Payment method is required',
    }),
    paymentRef: Joi.string().trim().max(100).allow('', null).optional().messages({
      'string.max': 'Payment reference must not exceed 100 characters',
    }),
    promoCode: Joi.string()
      .trim()
      .uppercase()
      .pattern(/^[A-Za-z0-9_-]{2,50}$/)
      .allow('', null)
      .optional()
      .messages({
        'string.pattern.base': 'Promo code must be 2-50 characters and contain only letters, numbers, hyphens, or underscores',
      }),
    discount: nonNegativeMoneyField('Discount').empty(Joi.valid('', null)).default(0),
    tax: nonNegativeMoneyField('Tax').empty(Joi.valid('', null)).default(0),
    paidAmount: nonNegativeMoneyField('Paid amount').required(),
    note: Joi.string().trim().max(1000).allow('', null).optional().messages({
      'string.max': 'Note must not exceed 1000 characters',
    }),
    items: Joi.array()
      .items(
        Joi.object({
          productId: idParamField('Product ID'),
          qty: Joi.number().integer().min(1).max(MAX_ITEM_QTY).required().messages({
            'number.base': 'Quantity must be a valid number',
            'number.integer': 'Quantity must be an integer',
            'number.min': 'Quantity must be at least 1',
            'number.max': `Quantity must not exceed ${MAX_ITEM_QTY}`,
            'any.required': 'Quantity is required',
          }),
        }),
      )
      .min(1)
      .max(200)
      .required()
      .messages({
        'array.base': 'Items must be an array',
        'array.min': 'At least one sale item is required',
        'array.max': 'A sale cannot exceed 200 line items',
        'any.required': 'Sale items are required',
      }),
  }),
};

export const updateSaleStatusSchema: ValidationSchema = {
  params: saleIdParamSchema.params,
  body: Joi.object({
    status: Joi.string().trim().lowercase().valid('cancelled', 'refunded').required().messages({
      'any.only': 'Target status must be cancelled or refunded',
      'any.required': 'Status is required',
    }),
    reason: Joi.string().trim().max(255).allow('', null).optional().messages({
      'string.max': 'Reason must not exceed 255 characters',
    }),
  }),
};

export const salesValidation = {
  listSalesSchema,
  saleIdParamSchema,
  saleInvoiceParamSchema,
  createSaleSchema,
  updateSaleStatusSchema,
};

export default salesValidation;
