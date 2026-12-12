import { Body, Controller, Get, Param, Post, Query, UseGuards, Inject } from '@nestjs/common';
import { Store } from '../store/store';
import { JwtAuthGuard, Roles, RolesGuard } from '../common/guards';
import { CurrentUser } from '../common/auth-context';
import { badRequest, conflict, deviceNotApproved, forbidden, notFound, paginate, parsePage, requireFields } from '../common/errors';
import { ScopeService } from '../common/scope';
import type { AttestationProvider } from '../notifications/providers';
import { ATTESTATION_PROVIDER } from '../providers/factory';
import { NotificationsService } from '../notifications/notifications.service';
import type { Device, User } from '../store/types';
import { assertRegistrationKey, isValidDevicePublicKey } from '../common/device-signature';
import { apiError } from '../common/errors';
import { HttpStatus } from '@nestjs/common';

@Controller('devices')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DevicesController {
  constructor(private store: Store, private scope: ScopeService, @Inject(ATTESTATION_PROVIDER) private attest: AttestationProvider, private notifications: NotificationsService) {}

  /** DEV-1/DEV-5: register (or replace) a device. One user = one active device. */
  @Post('register') async register(@CurrentUser() u: User, @Body() b: Record<string, unknown>) {
    requireFields(b, ['publicKey', 'platform']);
    // Step 6: a company-less user (e.g. Super Admin) has no company to bind
    // the device to. Previously the code stored companyId '' — an invalid
    // UUID that made the Postgres flush fail and silently dropped the row.
    // Field devices belong to company employees only; reject early.
    const companyId = u.companyId;
    if (!companyId) throw badRequest('No company: only company employees can register a field device');
    const platform = String(b.platform);
    if (!['android', 'ios'].includes(platform)) throw badRequest("platform must be 'android' or 'ios'");
    // Device-signature protocol: only a real EC P-256 SPKI key can be
    // registered (ES256, hardware/software storage). Stub keys such as
    // 'pk-…' are rejected here instead of becoming approved devices
    // whose signatures can never be verified.
    const { keyAlgorithm, keyStorage } = assertRegistrationKey(b);
    const attestation = await this.attest.verify(platform as 'android' | 'ios', String(b.attestationToken ?? ''));
    if (!attestation.passed) throw badRequest(`Device attestation failed. Use a genuine, untampered device. (${attestation.detail})`);
    const existing = [...this.store.devices.values()].find(d => d.userId === u.id && (d.status === 'APPROVED' || d.status === 'PENDING'));
    if (existing && existing.status === 'APPROVED') {
      // Replacement flow (DEV-5): new request goes to direct superior; old stays until approved.
      const req: Device = { id: this.store.id(), companyId, userId: u.id, publicKey: String(b.publicKey), keyAlgorithm, keyStorage, model: b.model ? String(b.model) : undefined, os: platform, osVersion: b.osVersion ? String(b.osVersion) : undefined, platform: platform as 'android' | 'ios', status: 'PENDING', attestation: { provider: attestation.provider, passed: true, detail: attestation.detail, checkedAt: this.store.now() }, autoRecoveries30d: 0, createdAt: this.store.now(), updatedAt: this.store.now() };
      this.store.devices.set(req.id, req);
      this.store.audit(companyId, u.id, u.role, 'DEVICE_REPLACE_REQUESTED', 'Device', req.id);
      return { ...req, note: 'Replacement requested. Your old device stays active until your manager approves the new one.' };
    }
    if (existing && existing.status === 'PENDING') throw conflict('A device registration is already pending approval');
    const d: Device = { id: this.store.id(), companyId, userId: u.id, publicKey: String(b.publicKey), keyAlgorithm, keyStorage, model: b.model ? String(b.model) : undefined, os: platform, osVersion: b.osVersion ? String(b.osVersion) : undefined, platform: platform as 'android' | 'ios', status: 'PENDING', attestation: { provider: attestation.provider, passed: true, detail: attestation.detail, checkedAt: this.store.now() }, autoRecoveries30d: 0, createdAt: this.store.now(), updatedAt: this.store.now() };
    this.store.devices.set(d.id, d);
    if (u.state === 'DEVICE_PENDING' || u.state === 'ACTIVATED') { /* stays DEVICE_PENDING until approval */ }
    this.store.audit(companyId, u.id, u.role, 'DEVICE_REGISTERED', 'Device', d.id);
    this.notifications.notifyManagers(companyId, u.id, 'New device pending approval', `${u.name} registered a ${platform} device (${d.model ?? 'unknown model'}).`, 'DEVICE');
    return d;
  }
  @Get('pending') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') pending(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    const all = [...this.store.devices.values()].filter(d => d.status === 'PENDING' && this.scope.sameCompany(u, d.companyId));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  /** Step 4: company device list (the web Employees page needs device status
   *  per employee; previously only /devices/pending and /devices/mine existed). */
  @Get() @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM', 'SUPER_ADMIN', 'MR') list(@CurrentUser() u: User, @Query() q: Record<string, unknown>) {
    // FULL-CHECK fix: MRs got a 403 on every web page because the
    // employees mapping best-effort-fetches this list. An MR may list
    // only their own devices; managers keep the company list.
    const all = [...this.store.devices.values()].filter(d => this.scope.sameCompany(u, d.companyId) && (u.role !== 'MR' || d.userId === u.id));
    return paginate(all, parsePage(q).page, parsePage(q).limit);
  }
  @Get('mine') mine(@CurrentUser() u: User) {
    return [...this.store.devices.values()].filter(d => d.userId === u.id);
  }
  private getDevice(id: string): Device { const d = this.store.devices.get(id); if (!d) throw notFound('Device not found'); return d; }
  private assertApprover(u: User, d: Device): void {
    this.scope.requireSameCompany(u, d.companyId);
    this.scope.requireNotSelf(u, d.userId, 'device'); // ROL-3
  }
  @Post(':id/approve') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') approve(@CurrentUser() u: User, @Param('id') id: string) {
    const d = this.getDevice(id); this.assertApprover(u, d);
    if (d.status !== 'PENDING') throw conflict(`Device is ${d.status}`);
    // A pending registration created before key validation (legacy stub
    // key) must not become an approved device: its signatures could
    // never verify. It stays PENDING so the manager can reject it and
    // the employee can register a real EC P-256 key.
    if (!isValidDevicePublicKey(d.publicKey) || (d.keyAlgorithm !== undefined && d.keyAlgorithm !== 'ES256')) {
      throw apiError('DEVICE_KEY_INVALID', 'Device has a legacy/invalid public key and cannot be approved; ask the employee to register a replacement device with a real EC P-256 key', HttpStatus.BAD_REQUEST);
    }
    // 1 user = 1 device: approving this one blocks any other approved device (DEV-1/DEV-5)
    let replacedApprovedDevice = false;
    for (const other of this.store.devices.values()) {
      if (other.userId === d.userId && other.id !== d.id && other.status === 'APPROVED') { other.status = 'BLOCKED'; other.updatedAt = this.store.now(); replacedApprovedDevice = true; }
    }
    // Approving a REPLACEMENT ends the old device's session at once:
    // revoke every refresh token for the user (persistent login must
    // not survive on the replaced phone). A first-ever approval does
    // not revoke — the employee just logged in to register.
    if (replacedApprovedDevice) {
      for (const t of this.store.refreshTokens.values()) if (t.userId === d.userId) t.revoked = true;
    }
    d.status = 'APPROVED'; d.updatedAt = this.store.now();
    const user = this.store.users.get(d.userId);
    if (user && user.state === 'DEVICE_PENDING') { user.state = 'ACTIVE'; user.updatedAt = this.store.now(); }
    this.store.audit(d.companyId, u.id, u.role, 'DEVICE_APPROVED', 'Device', d.id, 'PENDING', 'APPROVED');
    if (user) this.notifications.create(d.companyId, user.id, 'Device approved', 'Your phone is approved. You can now start your day.', 'DEVICE');
    return d;
  }
  @Post(':id/reject') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') reject(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const d = this.getDevice(id); this.assertApprover(u, d);
    requireFields(b, ['reason']);
    if (d.status !== 'PENDING') throw conflict(`Device is ${d.status}`);
    d.status = 'REJECTED'; d.updatedAt = this.store.now();
    this.store.audit(d.companyId, u.id, u.role, 'DEVICE_REJECTED', 'Device', d.id, 'PENDING', 'REJECTED');
    return d;
  }
  @Post(':id/block') @Roles('COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM') block(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const d = this.getDevice(id); this.assertApprover(u, d);
    requireFields(b, ['reason']);
    const old = d.status; d.status = 'BLOCKED'; d.updatedAt = this.store.now();
    for (const t of this.store.refreshTokens.values()) if (t.userId === d.userId) t.revoked = true;
    this.store.audit(d.companyId, u.id, u.role, 'DEVICE_BLOCKED', 'Device', d.id, old, 'BLOCKED');
    return d;
  }
  @Post(':id/replace-request') replaceRequest(@CurrentUser() u: User, @Param('id') id: string, @Body() b: Record<string, unknown>) {
    const d = this.getDevice(id);
    if (d.userId !== u.id) throw forbidden('Only the device owner can request a replacement');
    requireFields(b, ['reason']);
    this.store.audit(d.companyId, u.id, u.role, 'DEVICE_REPLACE_REQUESTED', 'Device', d.id, null, String(b.reason));
    return { ok: true, message: 'Replacement request noted. Register the new device; your manager will approve it.' };
  }
  /** Guard helper used by field ops: throws DEVICE_NOT_APPROVED unless approved. */
  requireApprovedDevice(userId: string): Device {
    const d = this.store.activeDeviceFor(userId);
    if (!d) throw deviceNotApproved('No approved device. Register your phone and wait for manager approval before attendance or visits.');
    return d;
  }
}
