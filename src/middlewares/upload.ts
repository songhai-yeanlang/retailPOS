import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import env from '../config/env.config';
import ApiError from '../utils/api-error';
import {
  deleteUploadedFile,
  saveProcessedWebpImage,
} from '../utils/file-storage.util';
import type { ProcessImageOptions, UploadSubfolder } from '../utils/file-storage.util';
import logger from '../utils/logger.util';

export type { ProcessImageOptions, UploadSubfolder };
export { deleteUploadedFile };

const ALLOWED_IMAGE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const MAX_FILE_SIZE_BYTES = env.upload.maxFileSizeMb * 1024 * 1024;

const multerInstance = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
      callback(
        ApiError.badRequest(
          'Unsupported file type. Only JPEG, PNG, WEBP, and GIF images are allowed',
        ),
      );
      return;
    }
    callback(null, true);
  },
});

export const uploadSingleImage = (fieldName = 'image'): RequestHandler => {
  return multerInstance.single(fieldName);
};

export const processUploadedImage = (
  subfolder: UploadSubfolder = 'general',
  options: ProcessImageOptions = {},
): RequestHandler => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    if (!req.file) {
      next();
      return;
    }

    try {
      const saved = await saveProcessedWebpImage(req.file.buffer, subfolder, options);

      req.file.filename = saved.fileName;
      req.file.destination = saved.targetDir;
      req.file.path = saved.relativePath;
      req.file.mimetype = 'image/webp';
      req.file.size = saved.size;

      next();
    } catch (error: unknown) {
      logger.warn('Failed to process uploaded image with sharp', error);
      next(ApiError.badRequest('Invalid or corrupted image file'));
    }
  };
};

export const uploadImage = (
  fieldName = 'image',
  subfolder: UploadSubfolder = 'general',
  options: ProcessImageOptions = {},
): RequestHandler[] => {
  return [uploadSingleImage(fieldName), processUploadedImage(subfolder, options)];
};

export default uploadImage;
