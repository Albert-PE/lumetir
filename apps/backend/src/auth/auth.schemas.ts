import { z } from "zod";

const normalizedEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320, "Email must be at most 320 characters")
  .pipe(z.email("Must be a valid email address"));

export const registerRequestSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z
      .string()
      .min(12, "Password must be at least 12 characters")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict();

export const loginRequestSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z
      .string()
      .min(1, "Password is required")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict();

export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface UserProfileResponse {
  id: string;
  email: string;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  expires_in_sec: number;
  user: UserProfileResponse;
}
