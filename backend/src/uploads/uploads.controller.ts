import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { requireFields } from '../common/errors';
import type { User } from '../store/types';

/** Stub signed-URL issuer (CONTRACT): returns a fake signed URL + object
 *  key. No real S3 is contacted; storage credentials never reach a phone. */
@Controller('uploads')
@UseGuards(JwtAuthGuard)
export class UploadsController {
  constructor(private store: Store) {}
  @Post('sign-url') sign(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['fileName', 'contentType']);
    const key = `uploads/${u.companyId ?? 'platform'}/${u.id}/${this.store.id()}-${String(b.fileName)}`;
    return { objectKey: key, uploadUrl: `https://stub-storage.local/${key}?signature=stub&expires=900`, expiresInSeconds: 900, note: 'Stub signed URL — no real object storage is used in v1.0 dev.' };
  }
}
