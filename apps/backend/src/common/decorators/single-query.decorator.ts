import { BadRequestException, createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

// Reads the raw value: the global ValidationPipe turns a repeated `@Query` string into "a,b".
export const SingleQuery = createParamDecorator(
  (name: string, ctx: ExecutionContext): string | undefined => {
    const value: unknown = ctx.switchToHttp().getRequest<Request>().query[name];
    if (value === undefined || typeof value === 'string') return value;
    throw new BadRequestException(`Query parameter ${name} must be given once`);
  }
);
