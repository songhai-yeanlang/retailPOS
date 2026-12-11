import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import env from '../config/env.config';
import logger from './logger.util';

export type UploadSubfolder = 'products' | 'payments' | 'general';

export interface ProcessImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
}

export interface SavedWebpImageResult {
  fileName: string;
  targetDir: string;
  relativePath: string;
  size: number;
}

const MAX_INPUT_PIXELS = 4096 * 4096;
const UPLOADS_ROOT = path.resolve(process.cwd(), env.upload.dir);

export const saveProcessedWebpImage = async (
  buffer: Buffer,
  subfolder: UploadSubfolder = 'general',
  options: ProcessImageOptions = {},
): Promise<SavedWebpImageResult> => {
  const maxWidth = options.maxWidth ?? 1200;
  const maxHeight = options.maxHeight ?? 1200;
  const quality = options.quality ?? 82;

  const targetDir = path.join(UPLOADS_ROOT, subfolder);
  await fs.mkdir(targetDir, { recursive: true });

  const fileName = `${Date.now()}-${crypto.randomUUID()}.webp`;
  const absolutePath = path.join(targetDir, fileName);

  const outputInfo = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .resize({
      width: maxWidth,
      height: maxHeight,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality })
    .toFile(absolutePath);

  return {
    fileName,
    targetDir,
    relativePath: path.posix.join(env.upload.dir, subfolder, fileName),
    size: outputInfo.size,
  };
};

export const deleteUploadedFile = async (relativePath: string | null | undefined): Promise<void> => {
  if (!relativePath) {
    return;
  }

  const normalized = relativePath.replace(/^[/\\]+/, '');
  const resolvedPath = path.resolve(process.cwd(), normalized);
  const relativeToRoot = path.relative(UPLOADS_ROOT, resolvedPath);

  if (
    !relativeToRoot ||
    relativeToRoot.startsWith('..') ||
    path.isAbsolute(relativeToRoot)
  ) {
    logger.warn('Blocked attempt to delete file outside uploads directory', { relativePath });
    return;
  }

  try {
    await fs.unlink(resolvedPath);
  } catch (error: unknown) {
    const isNotFound =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT';

    if (!isNotFound) {
      logger.warn('Failed to delete uploaded file', { relativePath, error });
    }
  }
};

export const fileStorageUtil = {
  saveProcessedWebpImage,
  deleteUploadedFile,
};

export default fileStorageUtil;
