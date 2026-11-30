import type { Request } from 'express';
import type { RequestMetadata } from '../types/common.types';

export const getRequestMeta = (req: Request): RequestMetadata => ({
  ipAddress: req.ip || req.socket?.remoteAddress || null,
  userAgent: req.get('user-agent') || null,
});

export default getRequestMeta;
