import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { AppError } from './errorHandler';
import { PermissionKey, resolveUserPermissions } from '../services/rbac.service';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  canViewAllLeads: boolean;
  isSuperAdmin: boolean;
  managerId: string | null;
  darkMode: boolean;
  permissions: PermissionKey[];
}

export type AuthRequest = Request;

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface JwtAccessPayload {
  sub: string;
  email: string;
  role: UserRole;
  type: 'access';
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
    }

    const token = authHeader.slice(7).trim();
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as JwtAccessPayload;
    if (payload.type !== 'access' || !payload.sub) {
      throw new AppError('Invalid access token', 401, 'INVALID_TOKEN');
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        canViewAllLeads: true,
        isSuperAdmin: true,
        managerId: true,
        darkMode: true,
      },
    });

    if (!user || !user.isActive) {
      throw new AppError('User account is inactive or missing', 401, 'ACCOUNT_INACTIVE');
    }

    const permissions = await resolveUserPermissions(
      user.id,
      user.role,
      user.isSuperAdmin,
      user.canViewAllLeads,
    );

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      canViewAllLeads: user.canViewAllLeads,
      isSuperAdmin: user.isSuperAdmin,
      managerId: user.managerId,
      darkMode: user.darkMode,
      permissions,
    };

    next();
  } catch (err) {
    if (err instanceof AppError) {
      next(err);
      return;
    }
    next(new AppError('Invalid or expired session token', 401, 'INVALID_TOKEN'));
  }
}

export function requireRole(...roles: UserRole[]) {
  const expanded = new Set<UserRole>(roles);
  if (expanded.has(UserRole.EMPLOYEE)) expanded.add(UserRole.SALESPERSON);
  if (expanded.has(UserRole.SALESPERSON)) expanded.add(UserRole.EMPLOYEE);

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError('Authentication required', 401, 'UNAUTHORIZED'));
      return;
    }
    if (!expanded.has(req.user.role)) {
      next(new AppError('Insufficient permissions for this action', 403, 'FORBIDDEN'));
      return;
    }
    next();
  };
}
