import Joi from 'joi';
import type { ValidationSchema } from '../../middlewares/validate';
import { booleanField } from '../../utils/validation.util';

const passwordField = Joi.string().min(6).max(100).required().messages({
  'string.empty': 'Password is required',
  'string.min': 'Password must be at least 6 characters long',
  'string.max': 'Password must not exceed 100 characters',
  'any.required': 'Password is required',
});

export const loginSchema: ValidationSchema = {
  body: Joi.object({
    username: Joi.string().trim().min(3).max(100).required().messages({
      'string.empty': 'Username or email is required',
      'string.min': 'Username or email must be at least 3 characters long',
      'any.required': 'Username or email is required',
    }),
    password: Joi.string().min(1).max(100).required().messages({
      'string.empty': 'Password is required',
      'any.required': 'Password is required',
    }),
  }),
};

export const refreshTokenSchema: ValidationSchema = {
  body: Joi.object({
    refreshToken: Joi.string().trim().min(10).max(1000).required().messages({
      'string.empty': 'Refresh token is required',
      'string.min': 'Invalid refresh token',
      'string.max': 'Invalid refresh token',
      'any.required': 'Refresh token is required',
    }),
  }),
};

export const logoutSchema: ValidationSchema = {
  body: Joi.object({
    allDevices: booleanField().optional().default(false),
    refreshToken: Joi.string()
      .trim()
      .min(10)
      .max(1000)
      .when('allDevices', {
        is: true,
        then: Joi.optional(),
        otherwise: Joi.required(),
      })
      .messages({
        'string.empty': 'Refresh token is required when logging out a single device',
        'string.min': 'Invalid refresh token',
        'string.max': 'Invalid refresh token',
        'any.required': 'Refresh token is required when logging out a single device',
      }),
  }),
};

export const updateProfileSchema: ValidationSchema = {
  body: Joi.object({
    fullName: Joi.string().trim().min(1).max(100).optional().messages({
      'string.empty': 'Full name cannot be empty',
      'string.max': 'Full name must not exceed 100 characters',
    }),
    email: Joi.string().trim().lowercase().email().max(100).allow('', null).optional().messages({
      'string.email': 'Email must be a valid email address',
      'string.max': 'Email must not exceed 100 characters',
    }),
  })
    .min(1)
    .messages({
      'object.min': 'At least one profile field must be provided',
    }),
};

export const changePasswordSchema: ValidationSchema = {
  body: Joi.object({
    currentPassword: Joi.string().min(1).max(100).required().messages({
      'string.empty': 'Current password is required',
      'any.required': 'Current password is required',
    }),
    newPassword: passwordField.messages({
      'string.empty': 'New password is required',
      'string.min': 'New password must be at least 6 characters long',
      'string.max': 'New password must not exceed 100 characters',
      'any.required': 'New password is required',
    }),
  }),
};

export const forgotPasswordSchema: ValidationSchema = {
  body: Joi.object({
    email: Joi.string().trim().lowercase().email().max(100).required().messages({
      'string.empty': 'Email is required',
      'string.email': 'Email must be a valid email address',
      'any.required': 'Email is required',
    }),
  }),
};

export const verifyOtpSchema: ValidationSchema = {
  body: Joi.object({
    email: Joi.string().trim().lowercase().email().max(100).required().messages({
      'string.empty': 'Email is required',
      'string.email': 'Email must be a valid email address',
      'any.required': 'Email is required',
    }),
    otp: Joi.string().trim().pattern(/^\d{6}$/).required().messages({
      'string.empty': 'OTP code is required',
      'string.pattern.base': 'OTP code must be a 6-digit number',
      'any.required': 'OTP code is required',
    }),
  }),
};

export const resetPasswordSchema: ValidationSchema = {
  body: Joi.object({
    token: Joi.string().trim().min(10).max(255).required().messages({
      'string.empty': 'Reset token is required',
      'any.required': 'Reset token is required',
    }),
    newPassword: passwordField.messages({
      'string.empty': 'New password is required',
      'string.min': 'New password must be at least 6 characters long',
      'string.max': 'New password must not exceed 100 characters',
      'any.required': 'New password is required',
    }),
  }).rename('resetToken', 'token', { ignoreUndefined: true, override: true }),
};

export const authValidation = {
  loginSchema,
  refreshTokenSchema,
  logoutSchema,
  updateProfileSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  verifyOtpSchema,
  resetPasswordSchema,
};

export default authValidation;
