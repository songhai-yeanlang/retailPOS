import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { booleanField, isoDateField } from '../../utils/validation.util';

export const dateRangeReportSchema: ValidationSchema = {
  query: Joi.object({
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
  }),
};

export const salesSummaryReportSchema: ValidationSchema = {
  query: Joi.object({
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    groupBy: Joi.string().trim().empty('').lowercase().valid('day', 'month', 'year').default('day'),
    userId: Joi.number().empty('').integer().positive().optional(),
    customerId: Joi.number().empty('').integer().positive().optional(),
    paymentMethodId: Joi.number().empty('').integer().positive().optional(),
  }),
};

export const topProductsReportSchema: ValidationSchema = {
  query: Joi.object({
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    categoryId: Joi.number().empty('').integer().positive().optional(),
    limit: Joi.number().empty('').integer().min(1).max(100).default(10),
    sortBy: Joi.string().trim().empty('').valid('qtySold', 'revenue', 'grossProfit').default('qtySold'),
    sortOrder: Joi.string().trim().empty('').lowercase().valid('asc', 'desc').default('desc'),
  }),
};

export const inventoryReportSchema: ValidationSchema = {
  query: Joi.object({
    categoryId: Joi.number().empty('').integer().positive().optional(),
    isActive: booleanField().empty('').optional(),
    lowStockLimit: Joi.number().empty('').integer().min(1).max(100).default(20),
  }),
};

export const purchasesSummaryReportSchema: ValidationSchema = {
  query: Joi.object({
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    supplierId: Joi.number().empty('').integer().positive().optional(),
    groupBy: Joi.string().trim().empty('').lowercase().valid('day', 'month', 'year').default('day'),
  }),
};

export const reportsValidation = {
  dateRangeReportSchema,
  salesSummaryReportSchema,
  topProductsReportSchema,
  inventoryReportSchema,
  purchasesSummaryReportSchema,
};

export default reportsValidation;
