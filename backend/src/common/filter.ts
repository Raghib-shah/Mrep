import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
/** Uniform error shape (CONTRACT.md): { error: { code, message } } */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp(); const res = ctx.getResponse();
    if (exception instanceof HttpException) {
      const body = exception.getResponse() as { error?: { code: string; message: string }; message?: string };
      const status = exception.getStatus();
      if (body?.error) { res.status(status).json(body); return; }
      const message = Array.isArray(body?.message) ? body.message.join('; ') : (body?.message ?? exception.message);
      res.status(status).json({ error: { code: status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'VALIDATION_ERROR', message } });
      return;
    }
    // eslint-disable-next-line no-console
    console.error(exception);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: { code: 'VALIDATION_ERROR', message: 'Internal server error' } });
  }
}
