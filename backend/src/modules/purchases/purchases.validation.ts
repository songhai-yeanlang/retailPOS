import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { idParamField, isoDateField } from '../../utils/validation.util';

const MAX_PRICE = 9999999999.99;
const MAX_ITEM_QTY = 1000000;

export const listPurchasesSchema: ValidationSchema = {
  query: Joi.object({
    page: Joi.number().empty('').integer().min(1).default(1),
    limit: Joi.number().empty('').integer().min(1).max(100).default(20),
    supplierId: Joi.number().empty('').integer().positive().optional(),
    userId: Joi.number().empty('').integer().positive().optional(),
    status: Joi.string().trim().empty('').lowercase().valid('received', 'pending', 'cancelled').optional(),
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    search: Joi.string().trim().empty('').max(100).optional(),
    sortBy: Joi.string().trim().empty('').valid('id', 'purchaseDate', 'totalAmount', 'status').default('purchaseDate'),
    sortOrder: Joi.string().trim().empty('').lowercase().valid('asc', 'desc').default('desc'),
  }),
};

export const purchaseIdParamSchema: ValidationSchema = {
  params: Joi.object({
    id: idParamField('Purchase ID'),
  }),
};

export const createPurchaseSchema: ValidationSchema = {
  body: Joi.object({
    referenceNo: Joi.string().trim().max(50).allow('', null).optional().messages({
      'string.max': 'Reference number must not exceed 50 characters',
    }),
    supplierId: Joi.number().integer().positive().allow('', null).optional().messages({
      'number.base': 'Supplier ID must be a valid number',
      'number.integer': 'Supplier ID must be an integer',
      'number.positive': 'Supplier ID must be a positive integer',
    }),
    status: Joi.string().trim().empty('').lowercase().valid('received', 'pending').default('received').messages({
      'any.only': 'Initial purchase status must be received or pending',
    }),
    note: Joi.string().trim().max(1000).allow('', null).optional().messages({
      'string.max': 'Note must not exceed 1000 characters',
    }),
    purchaseDate: isoDateField('purchaseDate').empty(Joi.valid('', null)),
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
          costPrice: Joi.number().min(0).max(MAX_PRICE).precision(2).required().messages({
            'number.base': 'Cost price must be a valid number',
            'number.min': 'Cost price cannot be negative',
            'number.max': `Cost price must not exceed ${MAX_PRICE}`,
            'any.required': 'Cost price is required',
          }),
        }),
      )
      .min(1)
      .max(200)
      .unique('productId')
      .required()
      .messages({
        'array.base': 'Items must be an array',
        'array.min': 'At least one purchase item is required',
        'array.max': 'A purchase cannot exceed 200 line items',
        'array.unique': 'Duplicate productId in purchase items is not allowed',
        'any.required': 'Purchase items are required',
      }),
  }),
};

export const updatePurchaseStatusSchema: ValidationSchema = {
  params: purchaseIdParamSchema.params,
  body: Joi.object({
    status: Joi.string().trim().lowercase().valid('received', 'cancelled').required().messages({
      'any.only': 'Target status must be received or cancelled',
      'any.required': 'Status is required',
    }),
    reason: Joi.string().trim().max(255).allow('', null).optional().messages({
      'string.max': 'Reason must not exceed 255 characters',
    }),
  }),
};

export const purchasesValidation = {
  listPurchasesSchema,
  purchaseIdParamSchema,
  createPurchaseSchema,
  updatePurchaseStatusSchema,
};

export default purchasesValidation;
