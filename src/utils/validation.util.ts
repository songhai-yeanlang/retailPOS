import Joi from 'joi';
import { isValidIsoDateOrDateTime } from './date.util';

export const validateIsoDateOrDateTime: Joi.CustomValidator<string> = (value, helpers) => {
  if (!isValidIsoDateOrDateTime(value)) {
    return helpers.error('any.invalid');
  }
  return value;
};

export const isoDateField = (fieldName: string) =>
  Joi.string()
    .trim()
    .empty('')
    .custom(validateIsoDateOrDateTime, 'ISO date/datetime validation')
    .optional()
    .messages({
      'any.invalid': `${fieldName} must be a valid date (YYYY-MM-DD) or ISO 8601 datetime`,
    });

export const booleanField = () =>
  Joi.boolean().truthy('1', 'true').falsy('0', 'false');

export const idParamField = (label: string) =>
  Joi.number().integer().positive().required().messages({
    'number.base': `${label} must be a valid number`,
    'number.integer': `${label} must be an integer`,
    'number.positive': `${label} must be a positive integer`,
    'any.required': `${label} is required`,
  });

export const validationUtil = {
  validateIsoDateOrDateTime,
  isoDateField,
  booleanField,
  idParamField,
};

export default validationUtil;
