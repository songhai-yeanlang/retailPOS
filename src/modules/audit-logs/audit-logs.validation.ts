import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { idParamField, isoDateField } from '../../utils/validation.util';

export const listAuditLogsSchema: ValidationSchema = {
  query: Joi.object({
    page: Joi.number().empty('').integer().min(1).default(1),
    limit: Joi.number().empty('').integer().min(1).max(100).default(20),
    userId: Joi.number().empty('').integer().positive().optional(),
    action: Joi.string().trim().empty('').max(50).optional(),
    tableName: Joi.string().trim().empty('').max(50).optional(),
    recordId: Joi.number().empty('').integer().positive().optional(),
    startDate: isoDateField('startDate'),
    endDate: isoDateField('endDate'),
    search: Joi.string().trim().empty('').max(100).optional(),
    sortOrder: Joi.string().trim().empty('').lowercase().valid('asc', 'desc').default('desc'),
  }),
};

export const auditLogIdParamSchema: ValidationSchema = {
  params: Joi.object({
    id: idParamField('Audit log ID'),
  }),
};

export const auditLogsValidation = {
  listAuditLogsSchema,
  auditLogIdParamSchema,
};

export default auditLogsValidation;
