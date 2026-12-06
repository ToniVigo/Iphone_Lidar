import { z } from "zod";

// Roles de usuario del sistema
export const UserRoleSchema = z.enum(["ADMIN", "MEMBER"]);

export type UserRole = z.infer<typeof UserRoleSchema>;

// Solicitud de login
export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

// Usuario autenticado
export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  role: UserRoleSchema,
  createdAt: z.string().datetime(),
});

export type AuthUser = z.infer<typeof AuthUserSchema>;

// Respuesta de login con token JWT
export const LoginResponseSchema = z.object({
  token: z.string().min(1),
  user: AuthUserSchema,
});

export type LoginResponse = z.infer<typeof LoginResponseSchema>;