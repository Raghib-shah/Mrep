import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { User } from '../store/types';
export interface AuthContext { user: User; }
export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): User => {
  const req = ctx.switchToHttp().getRequest();
  return req.user as User;
});
