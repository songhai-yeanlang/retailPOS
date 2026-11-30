import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate';
import { authRateLimiter, loginRateLimiter, otpRateLimiter } from '../../middlewares/rate-limiter';
import { validate } from '../../middlewares/validate';
import authController from './auth.controller';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshTokenSchema,
  resetPasswordSchema,
  updateProfileSchema,
  verifyOtpSchema,
} from './auth.validation';

const router = Router();

router.post('/login', loginRateLimiter, validate(loginSchema), authController.login);
router.post('/refresh', authRateLimiter, validate(refreshTokenSchema), authController.refreshToken);
router.post('/forgot-password', otpRateLimiter, validate(forgotPasswordSchema), authController.forgotPassword);
router.post('/verify-otp', otpRateLimiter, validate(verifyOtpSchema), authController.verifyOtp);
router.post('/reset-password', otpRateLimiter, validate(resetPasswordSchema), authController.resetPassword);

router.get('/me', authenticate, authController.getMe);
router.patch('/me', authenticate, validate(updateProfileSchema), authController.updateMe);
router.post('/logout', authenticate, validate(logoutSchema), authController.logout);
router.put('/change-password', authRateLimiter, authenticate, validate(changePasswordSchema), authController.changePassword);

export default router;
