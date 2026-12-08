import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** The JWT payload attached to the request by `JwtAuthGuard`. */
export interface AuthenticatedUser {
  /** Stellar account (G...) that signed the SEP-10 challenge. */
  address: string;
}

export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

/** Injects the authenticated wallet into a controller handler. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.user;
  },
);

/** Injects just the authenticated wallet address. */
export const CurrentAddress = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.user.address;
  },
);
