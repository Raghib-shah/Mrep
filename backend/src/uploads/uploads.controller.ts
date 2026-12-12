import { Body, Controller, Inject, Post, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, requireFields } from '../common/errors';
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
    // SECURITY-AUDIT fix: fileName was interpolated raw into the object
    // key — '../../../other-company/evil.jpg' escaped the user's prefix
    // (live PoC), and any content type (e.g. application/x-msdownload)
    // was accepted. Signboard photos are images only: whitelist the
    // content type, strip directories/traversal, and cap the name.
    const contentType = String(b.contentType);
    const ALLOWED = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]);
    const ext = ALLOWED.get(contentType);
    if (!ext) throw badRequest('Only JPEG, PNG or WebP images can be uploaded');
    const raw = String(b.fileName).replace(/\\/g, '/');
    const base = raw.split('/').pop() ?? 'photo';
    const clean = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'photo';
    const name = clean.includes('.') ? clean.replace(/\.[^.]*$/, `.${ext}`) : `${clean}.${ext}`;
    const key = `uploads/${u.companyId ?? 'platform'}/${u.id}/${this.store.id()}-${name}`;
    const signed = this.storage.signUpload(key, contentType);
    return { ...signed, note: signed.provider === 's3' ? 'Real S3-compatible presigned PUT URL — upload the file directly to storage.' : 'Stub signed URL — no real object storage is used in v1.0 dev.' };
  }
}
