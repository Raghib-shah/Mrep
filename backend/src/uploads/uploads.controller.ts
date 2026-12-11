import { Body, Controller, Inject, Post, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { requireFields } from '../common/errors';
import type { StorageProvider } from '../providers/storage.provider';
import { STORAGE_PROVIDER } from '../providers/factory';
import type { User } from '../store/types';

/** Signed-URL issuer (CONTRACT): the storage provider signs the URL.
 *  With no S3 config the stub returns a clearly-labelled fake URL and no
 *  real object storage is used; with S3_* configured it returns a real
 *  AWS SigV4 presigned PUT URL. Storage credentials never reach a phone. */
@Controller('uploads')
@UseGuards(JwtAuthGuard)
export class UploadsController {
  constructor(private store: Store, @Inject(STORAGE_PROVIDER) private storage: StorageProvider) {}
  @Post('sign-url') sign(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['fileName', 'contentType']);
    const key = `uploads/${u.companyId ?? 'platform'}/${u.id}/${this.store.id()}-${String(b.fileName)}`;
    const signed = this.storage.signUpload(key, String(b.contentType));
    return { ...signed, note: signed.provider === 's3' ? 'Real S3-compatible presigned PUT URL — upload the file directly to storage.' : 'Stub signed URL — no real object storage is used in v1.0 dev.' };
  }
}
